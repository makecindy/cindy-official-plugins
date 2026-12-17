"""Copy-on-write (APFS clonefile / Linux FICLONE) helpers with safe fallbacks."""
import ctypes
import errno
import json
import os
import shutil
import stat
import sys
import tempfile

_UNSUPPORTED_ERRNOS = frozenset(
    getattr(errno, name)
    for name in ('ENOTSUP', 'EOPNOTSUPP', 'EXDEV', 'ENOSYS', 'EINVAL', 'EBADF')
    if hasattr(errno, name)
)

_LIBC = None
if sys.platform == 'darwin':
    try:
        _libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
        _libc.clonefile.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint32]
        _libc.clonefile.restype = ctypes.c_int
        _LIBC = _libc
    except Exception:
        _LIBC = None

_FICLONE = 0x40049409 if sys.platform.startswith('linux') else None
if _FICLONE is not None:
    try:
        import fcntl as _fcntl
    except Exception:
        _fcntl = None
else:
    _fcntl = None


def clone_file_strict(src, dst, mode=None):
    """Create a true CoW clone (independent inode, shared extents). Never byte-copies."""
    src_s = os.fspath(src)
    dst_s = os.fspath(dst)
    try:
        st = os.lstat(src_s)
    except OSError as exc:
        return False, exc.errno or errno.ENOENT
    if stat.S_ISLNK(st.st_mode) or not stat.S_ISREG(st.st_mode):
        return False, errno.EINVAL

    if _LIBC is not None:
        ctypes.set_errno(0)
        rc = _LIBC.clonefile(os.fsencode(src_s), os.fsencode(dst_s), 0)
        if rc == 0:
            if mode is not None:
                try:
                    os.chmod(dst_s, mode & 0o777)
                except OSError:
                    pass
            return True, 0
        return False, ctypes.get_errno() or errno.ENOTSUP

    if _FICLONE is not None and _fcntl is not None:
        src_fd = dst_fd = -1
        created = False
        try:
            src_fd = os.open(src_s, os.O_RDONLY)
            file_mode = (mode if mode is not None else st.st_mode) & 0o777
            dst_fd = os.open(dst_s, os.O_WRONLY | os.O_CREAT | os.O_EXCL, file_mode)
            created = True
            _fcntl.ioctl(dst_fd, _FICLONE, src_fd)
            os.close(dst_fd)
            dst_fd = -1
            os.close(src_fd)
            src_fd = -1
            try:
                shutil.copystat(src_s, dst_s, follow_symlinks=False)
                if mode is not None:
                    os.chmod(dst_s, mode & 0o777)
            except OSError:
                pass
            return True, 0
        except OSError as exc:
            err = exc.errno or errno.ENOTSUP
            if dst_fd >= 0:
                try:
                    os.close(dst_fd)
                except OSError:
                    pass
            if src_fd >= 0:
                try:
                    os.close(src_fd)
                except OSError:
                    pass
            if created:
                try:
                    os.unlink(dst_s)
                except OSError:
                    pass
            return False, err

    return False, errno.ENOTSUP


def copy_file_cow(src, dst, *, follow_symlinks=True):
    """Drop-in shutil.copy2 replacement using CoW when available."""
    if not os.path.islink(src):
        ok, _ = clone_file_strict(src, dst)
        if ok:
            return dst
    return shutil.copy2(src, dst, follow_symlinks=follow_symlinks)


def _batch_clone_new(pairs):
    cloned = []
    supported = True
    for idx, item in enumerate(pairs):
        src = item.get('src')
        dst = item.get('dst')
        if not isinstance(src, str) or not isinstance(dst, str):
            continue
        ok, err = clone_file_strict(src, dst, item.get('chmod'))
        if ok:
            cloned.append(idx)
        elif err in _UNSUPPORTED_ERRNOS:
            supported = False
            break
    return {'supported': supported, 'cloned': cloned}


def _batch_replace_existing(pairs):
    deduped = 0
    saved_bytes = 0
    supported = True
    for item in pairs:
        src = item.get('src')
        dst = item.get('dst')
        if not isinstance(src, str) or not isinstance(dst, str) or src == dst:
            continue
        try:
            st_src = os.lstat(src)
            st_dst = os.lstat(dst)
        except OSError:
            continue
        if (
            stat.S_ISLNK(st_src.st_mode)
            or stat.S_ISLNK(st_dst.st_mode)
            or not stat.S_ISREG(st_src.st_mode)
            or not stat.S_ISREG(st_dst.st_mode)
            or st_src.st_size != st_dst.st_size
        ):
            continue
        if st_src.st_dev == st_dst.st_dev and st_src.st_ino == st_dst.st_ino:
            continue
        parent = os.path.dirname(dst)
        fd, tmp = tempfile.mkstemp(prefix='.cow-', suffix='.tmp', dir=parent)
        os.close(fd)
        try:
            os.unlink(tmp)
        except OSError:
            pass
        mode = item.get('chmod')
        if mode is None:
            mode = st_dst.st_mode & 0o777
        ok, err = clone_file_strict(src, tmp, mode)
        if not ok:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            if err in _UNSUPPORTED_ERRNOS:
                supported = False
                break
            continue
        try:
            os.replace(tmp, dst)
            deduped += 1
            saved_bytes += st_dst.st_size
        except OSError:
            try:
                os.unlink(tmp)
            except OSError:
                pass
    return {'supported': supported, 'deduped': deduped, 'savedBytes': saved_bytes}


def main():
    payload = json.load(sys.stdin)
    mode = payload.get('mode')
    pairs = payload.get('pairs') or []
    if mode == 'clone_new':
        out = _batch_clone_new(pairs)
    elif mode == 'replace_existing':
        out = _batch_replace_existing(pairs)
    else:
        raise ValueError('Unknown mode')
    sys.stdout.write(json.dumps(out))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception:
        sys.stdout.write(json.dumps({'supported': False, 'cloned': [], 'deduped': 0, 'savedBytes': 0}))
        sys.exit(0)
