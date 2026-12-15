# Contributing

Thanks for your interest in dev-hub.

- **Open an issue first** for anything beyond a small fix. dev-hub keeps its
  scope deliberately small: the planning board (`docs/plan.html`) lists what's
  planned and what isn't.
- **Read `CLAUDE.md`** before changing code. It holds the architecture rules
  (a small core plus self-contained features, every action a verb), which
  lint and `tests/architecture.test.ts` enforce.
- **Keep checks green.** Before you send a pull request, run:

  ```sh
  pnpm exec vp check
  pnpm exec vp test run
  ```

- **Keep commits small,** with short messages.
- **Report security problems privately,** as `SECURITY.md` describes.

By contributing, you agree that your contributions are licensed under the
Apache License 2.0, as the rest of the project is (`LICENSE`).
