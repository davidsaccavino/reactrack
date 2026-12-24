# Building a release for Google Play

How a Play-ready build gets made. Store listing text, data safety answers and
the Health Connect declaration are in [PLAY-STORE.md](PLAY-STORE.md). The phone
checks to run on a release build are in
[RELEASE-CHECKLIST.md](RELEASE-CHECKLIST.md).

## What the repo does for you

- **Version name** comes from `version` in `package.json`. Change it there only.
- **Version code** goes up by itself: the Release build workflow sets it to
  its run number plus 100. Play refuses an upload whose version code isn't
  higher than the last one, so upload bundles from that workflow, not from
  hand-made builds (those default to 1).
- **Release build in CI.** The Release build workflow builds the minified
  release APK on every pull request that touches the Android project,
  `package.json` or `capacitor.config.json`, and on demand from the Actions tab
  (Run workflow). Debug builds skip code shrinking, so this is the build that
  shows what testers will get.
- **Signing.** Until you add your upload key, that APK is signed with a
  throwaway key made for the one run. It installs fine for testing, but each
  run's key is different, so uninstall the old build before installing a new
  one (that deletes the app's data; export a backup first). Once the key is
  in, every build is signed with it, installs over the last one, and the
  workflow also produces the `.aab` bundle for Play.

## Adding your upload key (once)

These steps are yours: the key is a secret and should only ever be on your
computer and in the repository's secrets.

1. Make the key on your computer and keep the file and passwords somewhere
   safe, such as a password manager. Losing it means asking Google to reset it.
   ```bash
   keytool -genkey -v -keystore reactrack-upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload
   ```
2. In GitHub: the repository's Settings > Secrets and variables > Actions,
   add four repository secrets:
   - `REACTRACK_UPLOAD_KEYSTORE_BASE64`: the output of
     `base64 -w0 reactrack-upload.jks` (on a Mac, `base64 -i reactrack-upload.jks`)
   - `REACTRACK_UPLOAD_STORE_PASSWORD`
   - `REACTRACK_UPLOAD_KEY_ALIAS` (`upload` if you used the command above)
   - `REACTRACK_UPLOAD_KEY_PASSWORD`
3. Run the Release build workflow from the Actions tab. Its artifacts will be
   `reactrack-release-apk-upload-key` and `reactrack-release-bundle`.
4. In Play Console, turn on Play App Signing when you create the app. Google
   then re-signs what you upload with its own key, and your key only proves
   uploads come from you.

To build signed on your own computer instead, put an
`android/keystore.properties` file next to `android/build.gradle` (git ignores
it, and `*.jks` files):

```properties
storeFile=/full/path/to/reactrack-upload.jks
storePassword=...
keyAlias=upload
keyPassword=...
```

then `npm run build && npx cap sync android && cd android && ./gradlew bundleRelease`.

## Before each upload

- `src/lib/appInfo.ts` has a real Open Food Facts contact, not
  `CONTACT-PLACEHOLDER` (the workflow prints a warning while it's a placeholder),
  and the same contact is at the end of `docs/PRIVACY.md`.
- Raise `version` in `package.json` when testers should see a new version name.
- The phone checklist passes on that build's APK.
