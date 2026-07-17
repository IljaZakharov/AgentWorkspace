# Browser acceptance standard for UI/audio features

This standard was added after manual acceptance found that green unit/backend gates did not prove user-visible behavior.

For any feature with visible UI, browser interaction, voice/audio, or room/agent behavior:

1. **Browser/E2E required** — component/unit tests are not enough.
2. **Visible UI assertions** — tests must assert expected controls/text/buttons are actually rendered.
3. **Screenshots/artifacts** — Playwright screenshots or trace artifacts must be produced for acceptance-critical UI states.
4. **Fake/stub agent where needed** — room/agent features should include a deterministic fake agent connected through the real room protocol/path, not direct state mutation.
5. **Audio boundary proof** — if real audio playback cannot be asserted in CI, mock the browser audio/TTS boundary and assert playback is invoked with the expected payload.
6. **Negative/security path** — authz-sensitive agent endpoints need invalid/non-agent key coverage.
7. **Manual checklist mirrors tests** — the spec must say exactly what Ilia should see/click and what automated evidence proves.

Do not move UI/audio features to `ready_for_acceptance` without this evidence or an explicit documented exception.
