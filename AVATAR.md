# Avatar and movement notes

Avatar is now a deferred Agent Workspace feature, not the core product shell.

The current priority is the room-first workspace: single chat, durable table objects, and reliable agent connectors. Avatar should return as an optional widget or presentation mode that consumes the same room events, voice output, and semantic cues.

## Current avatar

The current browser avatar is `public/avatars/brunette.glb`. It is downloaded by `setup.sh` from:

```text
https://raw.githubusercontent.com/met4citizen/TalkingHead/main/avatars/brunette.glb
```

Source project: https://github.com/met4citizen/TalkingHead

TalkingHead README says `brunette.glb` was created at Ready Player Me and is free for developers for non-commercial use under CC BY-NC 4.0. Check licensing before public/commercial use.

Other sample avatars in that repo as of 2026-05-13:

- `avatarsdk.glb`
- `avaturn.glb`
- `brunette-t.glb`
- `brunette.glb`
- `mpfb.glb`
- `vroid.glb`

## Movement extension path

TalkingHead supports several layers we can extend later:

- Built-in moods: `neutral`, `happy`, `angry`, `sad`, `fear`, `disgust`, `love`, `sleep` via `head.setMood(mood)`.
- Built-in gestures via `head.playGesture(name, dur)`, including examples from the library such as `handup`, `index`, `ok`, `thumbup`, `thumbdown`, `shrug`, `namaste`, and emoji gestures.
- Custom gesture templates: add entries to `head.gestureTemplates`.
- Custom mood/idle/speaking animation templates: add entries to `head.animMoods`.
- External Mixamo FBX animations/poses: `head.playAnimation(url, ...)` / `head.playPose(url, ...)`, assuming compatible rig.

Recommended next design: add a separate cue layer from agent responses, e.g. `{mood, gesture, intensity}` metadata, then frontend maps those cues to TalkingHead calls without polluting spoken/chat text.

## Product role

Planned modes:

- disabled;
- small corner avatar;
- workspace widget;
- fullscreen avatar mode that hides the desk.

Avatar should be driven by:

- assistant speaking state;
- TTS timing;
- semantic mood/gesture cues;
- optional user-selected persona.
