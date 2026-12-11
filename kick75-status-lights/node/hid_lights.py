"""Kick75 IO side-light controller for the Cindy plugin.

HID transport adapted from Pixelmoss/codex-kick75-status-lights (MIT) and its
Windows port 1650077398-sketch/codex-kick75-status-lights-windows (MIT).
Only a temporary session is negotiated: it reads the current light state and
writes the 8 side-light bytes. No firmware, keymap or persistent settings are
touched.
"""
import ctypes as C
from ctypes import wintypes as W
import json
import os
from pathlib import Path
import sys
import threading
import time

kernel = C.WinDLL('kernel32', use_last_error=True)
setup = C.WinDLL('setupapi', use_last_error=True)
hid = C.WinDLL('hid', use_last_error=True)


class GUID(C.Structure):
    _fields_ = [('a', W.DWORD), ('b', W.WORD), ('c', W.WORD), ('d', C.c_ubyte * 8)]


class Interface(C.Structure):
    _fields_ = [('size', W.DWORD), ('guid', GUID), ('flags', W.DWORD), ('reserved', C.c_size_t)]


class Overlapped(C.Structure):
    _fields_ = [('internal', C.c_size_t), ('high', C.c_size_t), ('offset', W.DWORD),
                ('offsetHigh', W.DWORD), ('event', W.HANDLE)]


setup.SetupDiGetClassDevsW.argtypes = [C.POINTER(GUID), W.LPCWSTR, W.HWND, W.DWORD]
setup.SetupDiGetClassDevsW.restype = W.HANDLE
setup.SetupDiEnumDeviceInterfaces.argtypes = [W.HANDLE, C.c_void_p, C.POINTER(GUID), W.DWORD, C.POINTER(Interface)]
setup.SetupDiGetDeviceInterfaceDetailW.argtypes = [W.HANDLE, C.POINTER(Interface), C.c_void_p, W.DWORD, C.POINTER(W.DWORD), C.c_void_p]
setup.SetupDiDestroyDeviceInfoList.argtypes = [W.HANDLE]
kernel.CreateFileW.argtypes = [W.LPCWSTR, W.DWORD, W.DWORD, C.c_void_p, W.DWORD, W.DWORD, W.HANDLE]
kernel.CreateFileW.restype = W.HANDLE
kernel.CloseHandle.argtypes = [W.HANDLE]
kernel.CreateEventW.argtypes = [C.c_void_p, W.BOOL, W.BOOL, W.LPCWSTR]
kernel.CreateEventW.restype = W.HANDLE
kernel.ReadFile.argtypes = [W.HANDLE, C.c_void_p, W.DWORD, C.POINTER(W.DWORD), C.POINTER(Overlapped)]
kernel.WriteFile.argtypes = kernel.ReadFile.argtypes
kernel.WaitForSingleObject.argtypes = [W.HANDLE, W.DWORD]
kernel.GetOverlappedResult.argtypes = [W.HANDLE, C.POINTER(Overlapped), C.POINTER(W.DWORD), W.BOOL]
kernel.CancelIoEx.argtypes = [W.HANDLE, C.POINTER(Overlapped)]
hid.HidD_GetPreparsedData.argtypes = [W.HANDLE, C.POINTER(C.c_void_p)]
hid.HidD_FreePreparsedData.argtypes = [C.c_void_p]
hid.HidP_GetCaps.argtypes = [C.c_void_p, C.c_void_p]
hid.HidD_SetNumInputBuffers.argtypes = [W.HANDLE, W.DWORD]
hid.HidD_FlushQueue.argtypes = [W.HANDLE]


def device_paths():
    guid = GUID()
    hid.HidD_GetHidGuid(C.byref(guid))
    info = setup.SetupDiGetClassDevsW(C.byref(guid), None, None, 18)
    if info == C.c_void_p(-1).value:
        raise C.WinError(C.get_last_error())
    try:
        index = 0
        while True:
            interface = Interface()
            interface.size = C.sizeof(interface)
            if not setup.SetupDiEnumDeviceInterfaces(info, None, C.byref(guid), index, C.byref(interface)):
                if C.get_last_error() == 259:
                    break
                raise C.WinError(C.get_last_error())
            index += 1
            required = W.DWORD()
            setup.SetupDiGetDeviceInterfaceDetailW(info, C.byref(interface), None, 0, C.byref(required), None)
            detail = C.create_string_buffer(required.value)
            C.cast(detail, C.POINTER(W.DWORD))[0] = 8 if C.sizeof(C.c_void_p) == 8 else 6
            if setup.SetupDiGetDeviceInterfaceDetailW(info, C.byref(interface), detail, required.value, None, None):
                path = C.wstring_at(C.addressof(detail) + 4)
                if 'vid_19f5&pid_1026' in path.lower():
                    yield path
    finally:
        setup.SetupDiDestroyDeviceInfoList(info)


class Keyboard:
    def __init__(self):
        self.handle = None
        self.candidates = []
        self.side_writes = 0
        for path in device_paths():
            handle = kernel.CreateFileW(path, 0xC0000000, 3, None, 3, 0x40000000, None)
            if handle == C.c_void_p(-1).value:
                self.candidates.append({'path': path, 'error': C.get_last_error()})
                continue
            data = C.c_void_p()
            try:
                if not hid.HidD_GetPreparsedData(handle, C.byref(data)):
                    continue
                caps = (C.c_ushort * 32)()
                if hid.HidP_GetCaps(data, caps) != 0x110000:
                    continue
                usage, page, input_size, output_size = caps[:4]
                self.candidates.append({'path': path, 'usage': usage, 'page': page,
                                        'input': input_size, 'output': output_size})
                if (usage, page, input_size, output_size) == (0, 1, 65, 65):
                    self.handle = handle
                    self.path = path
                    break
            finally:
                if data.value:
                    hid.HidD_FreePreparsedData(data)
                if self.handle != handle:
                    kernel.CloseHandle(handle)
        if not self.handle:
            raise RuntimeError('Kick75 raw HID not available: ' + json.dumps(self.candidates))
        hid.HidD_SetNumInputBuffers(self.handle, 64)
        hid.HidD_FlushQueue(self.handle)
        secret = bytearray(64)
        secret[0:2] = bytes([0x55, 0xEE])
        secret[8:] = os.urandom(56)
        self.key = secret[28] or 0xAA
        secret[28] = self.key
        self.exchange(secret)
        base = self.read_data(0xA0, 8, 0)
        if base[0] not in (0, 1):
            self.close()
            raise RuntimeError('Unsupported keyboard active mode: ' + base.hex())
        self.mode = base[0]

    def close(self):
        if self.handle:
            kernel.CloseHandle(self.handle)
            self.handle = None

    def io(self, buffer, write=False, timeout=1500):
        event = kernel.CreateEventW(None, True, False, None)
        overlap = Overlapped()
        overlap.event = event
        count = W.DWORD()
        try:
            ok = (kernel.WriteFile if write else kernel.ReadFile)(self.handle, buffer, len(buffer),
                                                                  C.byref(count), C.byref(overlap))
            if not ok:
                error = C.get_last_error()
                if error != 997:
                    raise C.WinError(error)
                if kernel.WaitForSingleObject(event, timeout) != 0:
                    kernel.CancelIoEx(self.handle, C.byref(overlap))
                    kernel.GetOverlappedResult(self.handle, C.byref(overlap), C.byref(count), True)
                    raise TimeoutError('HID transfer timed out')
                if not kernel.GetOverlappedResult(self.handle, C.byref(overlap), C.byref(count), False):
                    raise C.WinError(C.get_last_error())
            return count.value
        finally:
            kernel.CloseHandle(event)

    def exchange(self, report):
        if report[1] not in (0xEE, 0xA0, 0xD5, 0xD6):
            raise ValueError('Unsupported command')
        report[3] = sum(report[4:]) & 255
        # Drop acknowledgements left over from earlier animation frames so the
        # reply we read next belongs to this command.
        hid.HidD_FlushQueue(self.handle)
        output = (C.c_ubyte * 65)(0, *report)
        if self.io(output, True) != 65:
            raise RuntimeError('Incomplete HID write')
        # Animation writes can leave their own responses queued; keep reading
        # until the reply matches this command instead of consuming a stale one.
        last = None
        for _ in range(6):
            response = (C.c_ubyte * 65)()
            count = self.io(response)
            raw = bytes(response)[1:]
            last = bytes(response).hex()
            if count == 65 and raw[:2] == bytes([0xAA, report[1]]) and raw[3] == sum(raw[4:]) & 255:
                return raw
        raise RuntimeError('Invalid HID response: ' + str(last))

    def frame(self, command, address, length, payload=b'', mode=None):
        if mode is None:
            mode = getattr(self, 'mode', 0) if command in (0xD5, 0xD6) else 0
        report = bytearray(64)
        report[:2] = bytes([0x55, command])
        report[4:8] = bytes([length ^ self.key, (address & 255) ^ self.key,
                             (address >> 8) ^ self.key, mode ^ self.key])
        for i, value in enumerate(payload):
            report[8 + i] = value ^ self.key
        return self.exchange(report)

    def read_data(self, command, length, mode):
        response = self.frame(command, 0, length, mode=mode)
        if bytes(x ^ self.key for x in response[4:8]) != bytes([length, 0, 0, mode]):
            raise RuntimeError('Unexpected light-state fields')
        return bytes(x ^ self.key for x in response[8:8 + length])

    def read(self):
        return self.read_data(0xD5, 17, getattr(self, 'mode', 0))

    def set_side(self, side):
        if len(side) != 8:
            raise ValueError('Side state must have 8 bytes')
        self.side_writes += 1
        self.frame(0xD6, 9, 8, side)

    def wait_state(self, side, main=None, attempts=8):
        for attempt in range(attempts):
            state = self.read()
            if state[9:] == side and (main is None or state[:9] == main):
                return state
            if attempt + 1 < attempts:
                time.sleep(.1)
        return state

    def set_side_verified(self, side, main=None):
        self.set_side(side)
        actual = self.wait_state(side, main)
        if actual[9:] == side and (main is None or actual[:9] == main):
            return actual
        if side[1] <= 100 and actual[9] == side[0] and actual[11:] == side[2:] and (main is None or actual[:9] == main):
            self.frame(0xD6, 10, 1, side[1:2])
            actual = self.wait_state(side, main)
        if actual[9:] != side or (main is not None and actual[:9] != main):
            raise RuntimeError('Readback mismatch: expected side=' + side.hex() + ' actual full=' + actual.hex())
        return actual


COLORS = {
    'waiting': (36, 170, 211),
    'running': (226, 117, 19),
    'done': (68, 174, 87),
    'error': (255, 0, 0),
}
BACKUP_DIR = Path(os.environ.get('LOCALAPPDATA', str(Path.home()))) / 'Kick75StatusLights'


def side_bytes(color, brightness, mode=2):
    return bytes([mode, max(0, min(100, int(brightness))), 1, 0, 0,
                  color[0] & 255, color[1] & 255, color[2] & 255])


class Lights:
    def __init__(self):
        self.keyboard = None
        self.mode = 0
        self.original = None
        self.lock = threading.Lock()
        self.state = 'idle'
        self.effect = 'solid'
        self.color = COLORS['running']
        self.max_brightness = 100
        self.blink = False
        self.blink_on = True
        self.blink_period = 0.8
        self.last_blink = 0.0
        self.running = True
        self.thread = None
        self.error = None
        self.failures = 0
        self.connect()

    def connect(self):
        self.keyboard = Keyboard()
        self.mode = self.keyboard.mode
        snapshot = self.keyboard.read()
        backup = BACKUP_DIR / ('original-mode%d.json' % self.mode)
        flag = BACKUP_DIR / ('active-mode%d.flag' % self.mode)
        original = None
        # Only reuse a saved snapshot when the previous process crashed while
        # still controlling the lights (flag present). After a clean release the
        # current effect belongs to the user and must be treated as the baseline.
        if flag.exists():
            try:
                saved = json.loads(backup.read_text(encoding='utf-8'))
                if saved.get('mode') == self.mode and isinstance(saved.get('side'), str) and len(saved['side']) == 16:
                    original = bytes.fromhex(saved['side'])
            except Exception:
                original = None
        if original is None:
            original = snapshot[9:]
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        backup.write_text(json.dumps({'side': original.hex(), 'mode': self.mode,
                                      'time': time.time()}, indent=2), encoding='utf-8')
        self.original = original

    def mark_active(self):
        BACKUP_DIR.mkdir(parents=True, exist_ok=True)
        (BACKUP_DIR / ('active-mode%d.flag' % self.mode)).write_text('1', encoding='utf-8')

    def release(self):
        try:
            (BACKUP_DIR / ('active-mode%d.flag' % self.mode)).unlink()
        except FileNotFoundError:
            pass

    def reconnect(self):
        try:
            if self.keyboard:
                self.keyboard.close()
        except Exception:
            pass
        self.keyboard = None
        self.connect()

    def attempt(self, action):
        last = None
        for attempt in range(3):
            try:
                if self.keyboard is None:
                    self.connect()
                with self.lock:
                    return action()
            except Exception as exc:
                last = exc
                try:
                    self.reconnect()
                except Exception as rexc:
                    last = rexc
                time.sleep(0.5)
        raise last

    def ensure_thread(self):
        if self.thread and self.thread.is_alive():
            return
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()

    def write_current(self):
        mode = 3 if self.effect == 'breathe' else 2
        brightness = 0 if self.effect == 'off' else self.max_brightness
        if self.effect == 'blink':
            brightness = self.max_brightness if self.blink_on else 0
        self.keyboard.set_side_verified(side_bytes(self.color, brightness, mode), None)

    def loop(self):
        while self.running:
            if self.state == 'idle':
                time.sleep(.3)
                continue
            if self.effect == 'blink':
                # Blink is the only software animation: one write per 0.8s phase.
                now = time.time()
                if now - self.last_blink >= self.blink_period:
                    self.last_blink = now
                    self.blink_on = not self.blink_on
                    try:
                        with self.lock:
                            self.keyboard.set_side(side_bytes(
                                self.color, self.max_brightness if self.blink_on else 0, 2))
                        self.error = None
                        self.failures = 0
                    except Exception as exc:
                        self.error = str(exc)
                        self.failures += 1
                        if self.failures >= 3:
                            self.failures = 0
                            try:
                                self.reconnect()
                                with self.lock:
                                    self.write_current()
                            except Exception:
                                pass
                        time.sleep(1.0)
                time.sleep(.1)
            else:
                # Static (0x02) or firmware breathing (0x03): no periodic writes.
                time.sleep(.5)

    def set_state(self, state, color=None, effect=None, brightness=None, blink_ms=None):
        if state not in COLORS and state != 'idle':
            raise ValueError('Unsupported state: ' + state)
        self.ensure_thread()

        def action():
            if state == 'idle':
                self.state = 'idle'
                self.keyboard.set_side_verified(self.original, None)
                self.release()
                return
            self.state = state
            self.color = tuple(color) if isinstance(color, (list, tuple)) and len(color) == 3 else COLORS[state]
            self.effect = effect if effect in ('blink', 'breathe', 'solid', 'off') else 'solid'
            self.max_brightness = max(0, min(100, int(brightness))) if brightness is not None else 100
            self.blink = self.effect == 'blink'
            self.blink_on = True
            if blink_ms is not None:
                try:
                    self.blink_period = max(0.15, min(3.0, float(blink_ms) / 1000.0))
                except (TypeError, ValueError):
                    self.blink_period = 0.8
            self.last_blink = time.time()
            mode = 3 if self.effect == 'breathe' else 2
            value = 0 if self.effect == 'off' else self.max_brightness
            self.keyboard.set_side_verified(side_bytes(self.color, value, mode), None)
            self.mark_active()

        self.attempt(action)
        return {'ok': True, 'mode': self.mode}

    def stop(self):
        # Stop the animation without touching HID; used when another program
        # (NuPhyIO) holds the keyboard and a normal restore cannot be written.
        with self.lock:
            self.state = 'idle'

    def status(self):
        with self.lock:
            return {'ok': True, 'mode': self.mode, 'state': self.state,
                    'writes': getattr(self.keyboard, 'side_writes', 0)}

    def test(self, seconds=5):
        previous = (self.state, self.color, self.effect, self.max_brightness)

        def green():
            self.state = 'idle'
            self.keyboard.set_side_verified(side_bytes((0, 255, 0), 100), None)

        def restore():
            self.keyboard.set_side_verified(self.original, None)

        try:
            self.attempt(green)
            time.sleep(seconds)
        finally:
            try:
                self.attempt(restore)
            finally:
                if previous[0] != 'idle':
                    # A task may still be waiting/running; resume its live effect
                    # instead of leaving the keyboard at the captured baseline.
                    self.state, self.color, self.effect, self.max_brightness = previous
                    self.attempt(self.write_current)
                    self.mark_active()
                else:
                    self.state = 'idle'
                    self.release()
        return {'ok': True, 'mode': self.mode, 'state': self.state}

    def shutdown(self):
        self.running = False
        try:
            with self.lock:
                self.state = 'idle'
                if self.keyboard and self.original is not None:
                    self.keyboard.set_side_verified(self.original, None)
                    self.release()
        except Exception:
            pass
        if self.keyboard:
            self.keyboard.close()


def reply(payload, request_id=None):
    if request_id is not None:
        payload = dict(payload)
        payload['id'] = request_id
    sys.stdout.write(json.dumps(payload) + '\n')
    sys.stdout.flush()


def main():
    lights = None
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            command = json.loads(line)
        except ValueError:
            reply({'ok': False, 'error': 'invalid json'})
            continue
        name = command.get('cmd')
        request_id = command.get('id')
        try:
            if lights is None:
                lights = Lights()
            if name == 'state':
                reply(lights.set_state(
                    str(command.get('state') or 'idle'),
                    color=command.get('color'),
                    effect=command.get('effect'),
                    brightness=command.get('brightness'),
                    blink_ms=command.get('blinkMs')), request_id)
            elif name == 'test':
                reply(lights.test(), request_id)
            elif name == 'stop':
                lights.stop()
                reply({'ok': True}, request_id)
            elif name == 'status':
                reply(lights.status(), request_id)
            elif name == 'exit':
                lights.shutdown()
                reply({'ok': True}, request_id)
                return
            else:
                reply({'ok': False, 'error': 'unknown command'}, request_id)
        except Exception as exc:
            reply({'ok': False, 'error': str(exc)}, request_id)
    if lights is not None:
        lights.shutdown()


if __name__ == '__main__':
    main()
