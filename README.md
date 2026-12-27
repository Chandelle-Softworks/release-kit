# release-kit

One way to release every Chandelle Softworks app. Build, test, sign, publish and tell Volet Ballet are the same steps on GitHub and on the ThinkPad, so a release can go out while GitHub Actions is refusing to work.

There are no keys in here, and none are ever written to a log.

## Releasing

**Normally:** raise the version, merge, push the tag `vX.Y.Z`. The app's workflow does the rest, or, for an app whose key signs inside Nutcracker, all of it up to signing. Then Josiah's PC takes over (next part).

### Signed inside Nutcracker

With `"nutcracker": { "sign": <entry> }` in `release.json`, the key never leaves the vault, and nobody is asked. Josiah gets Nutcracker's alert for each version. GitHub cannot reach the vault, so it builds and tests, and a PC where Nutcracker is signed in does the rest:

```bash
node release.mjs local schedule magpie another-app   # every 10 minutes; --off stops it
node release.mjs local watch magpie                  # once, now
```

Each pass fetches the build of a version tag that is not released yet, checks that it was made from the commit the tag names, has Nutcracker sign it, checks the result with Android's own tool, and releases the phone and Windows apps together. A version older than the newest one released is skipped, even if GitHub builds it later.

The scheduled pass needs the PC on, Josiah signed in to Windows (the screen may be locked), and Nutcracker running and signed in. A PC that was asleep or off catches up when it is back; it is never woken for this. GitHub keeps a build for the time set under the repository's Actions settings (90 days unless changed). What happened is in `%LOCALAPPDATA%\release-kit\watch.log`. The next pass tries again after a failure. When an app has been stuck for half an hour, because a pass keeps failing or GitHub did not build the tag, Josiah gets an urgent task in Volet Ballet, which also shows in his Microsoft To Do. It closes itself when the release is out. With Nutcracker signed out Volet Ballet cannot be reached, so Windows shows a notification on the PC instead. A PC that is off tells nobody.

It needs Nutcracker 1.5.34 or newer, and an app for Android 7 or newer.

**When GitHub Actions is down or locked**, on the ThinkPad:

```bash
node release.mjs local all magpie another-app
```

It builds what is on each app's `main`, runs the app's checks, signs, and releases. Keys that sign inside Nutcracker need no approval. The others need one Windows Hello approval for up to 20 keys. `local prepare`, `local sign` and `local publish` are the same thing in three steps, so the building can be done before anyone is at the PC. `node release.mjs` lists everything.

This needs GitHub itself (git and releases) and Nutcracker to be reachable. A billing lock leaves both working.

Whatever is released first wins. If the other side builds the same version later, it offers the file that is already out.

## A new app

```bash
node release.mjs new my-app --name "My App"
```

Makes the app's one permanent signing key, keeps it in Nutcracker (first approval), signs with the kept copy to prove that it works (second approval), and only then gives it to GitHub as `ANDROID_SIGNING_KEY`. It refuses an app that already has a key.

Then the app needs a `release.json`:

```json
{
  "app": "my-app",
  "name": "My App",
  "repo": "Chandelle-Softworks/my-app",
  "planner": "my-app",
  "public": false,
  "version": { "file": "package.json", "match": "\"version\": \"([^\"]+)\"" },
  "check": ["npm test"],
  "android": {
    "build": "bash android/build.sh",
    "unsigned": "dist/unsigned.apk",
    "file": "My-App-v{version}.apk",
    "certificate": "printed by new",
    "nutcracker": { "key": 1234567 }
  },
  "windows": {
    "build": "pwsh -NoProfile -File windows/build.ps1",
    "test": "pwsh -NoProfile -File windows/test.ps1",
    "file": "dist/My-App-Setup-v{version}.exe"
  }
}
```

- `android` and `windows` are each optional. Commands run in Bash from the app's folder, on Linux and on Windows (Git Bash).
- `public: true` also publishes to [chandelle-releases](https://github.com/Chandelle-Softworks/chandelle-releases), which is what installed copies read. Leave it out to keep that a decision made with Volet Ballet's **Publish publicly…** button.
- `permanent` names a link that always gives the newest file, as `magpie-latest/Magpie.apk` does.
- `planner` is the project's id in Volet Ballet.
- `"nutcracker": { "sign": 1234567 }` names a release-signing key that stays inside Nutcracker.
- An older key kept as two Nutcracker entries is `"nutcracker": { "key": 1111111, "password": 2222222 }`.
- `windows.test` runs on GitHub only, because such tests install things and use the mouse. `windows.testHere` is the command for the ThinkPad. Without one the kit stops, unless `--windows-tested` says that it was tested another way.

And a workflow:

```yaml
on:
  push: { branches: [main], tags: ['v*'] }
  pull_request:
permissions: { contents: write }
jobs:
  release:
    uses: Chandelle-Softworks/release-kit/.github/workflows/release.yml@v1
    with: { android: true, windows: true }
    secrets: inherit
```

GitHub lets a public app use this only while release-kit is public too.

## Where keys go

- **Inside Nutcracker** (`sign`): nowhere. The vault gets two short blocks and gives back signatures.
- **On GitHub:** the app's own secret, given to the signing step only, after the app's code has run.
- **On the ThinkPad, for the other keys:** Nutcracker hands the keys to the signing process after the approval. They stay in memory. Nothing is stored on the PC.
- A signed app is thrown away unless it verifies with the certificate in `release.json`.

## Changing the kit

`node --test` runs the ThinkPad path with throwaway keys and stand-ins for Nutcracker and GitHub. It needs a JDK (17 or newer) and the Android build-tools, and takes about a minute. Apps use the tag `v1`: move it once a change has passed.
