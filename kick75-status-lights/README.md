# Kick75 Status Lights

Show Cindy task states on the five side lights of a NuPhy Kick75 IO keyboard, so you can tell when an agent is running, needs your confirmation, finishes or fails without watching the screen.

| State | Default effect |
| --- | --- |
| Waiting for you (permission request, question) | Agent color blinking |
| Running | Agent color breathing |
| Done | Solid green, then the original effect |
| Error | Solid red |
| Idle | Restores the side-light effect captured before takeover |

## Requirements

- Windows 10/11.
- NuPhy Kick75 IO, USB VID/PID `19F5:1026`.
- A **USB data connection**. Bluetooth and the 2.4 GHz receiver do not expose the lighting control channel.
- Python 3.9 or newer on `PATH` (the plugin uses the Windows HID APIs through Python's `ctypes`; no pip packages are needed).
- NuPhyIO must be closed while the plugin controls the lights.

## Settings

The plugin page has a settings panel where you can enable or disable alerts, choose the color for each state, set the done-hold duration and brightness, and run a five-second green test.

## Privacy and scope

The plugin only receives task-state metadata (phase and timing) from Cindy; it never reads prompts, messages, tool input or results. It writes only the eight side-light bytes of the keyboard: main-key lighting, keymaps, firmware and persistent settings are untouched. The original side-light state is saved and restored when no task is active.

## Attribution

The HID transport and side-light protocol are adapted from [Pixelmoss/codex-kick75-status-lights](https://github.com/Pixelmoss/codex-kick75-status-lights) (MIT) and its Windows port (MIT).
