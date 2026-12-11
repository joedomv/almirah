# Building the iOS app for TestFlight

The family installs the iOS app through TestFlight (ADR 0010). An iOS build cannot be made on Linux, and none has been made yet: these are the steps for the owner. They use **EAS Build**, Expo's build service, which signs the app and keeps the certificates for you, and **EAS Submit**, which uploads the build to TestFlight. The build itself runs on Expo's Macs, so a Mac of your own is not strictly needed; the steps below were written for one and have not been run.

The repo is set up for EAS: `apps/client/eas.json` has one profile, `production`. There is no Xcode project in the repo; EAS makes one for each build.

## What you need once

1. **An Apple Developer Program membership** (99 USD a year), as yourself or as an organisation: <https://developer.apple.com/programs/enroll/>. Enrolment can take a day or two.
2. **An Expo account** (free): <https://expo.dev/signup>. The free plan includes a small number of iOS builds each month, enough for a family app.
3. **Node 24 and pnpm** on the Mac (`corepack enable` gives pnpm), and this repo cloned.
4. **A bundle id**: the app's permanent name at Apple, in reverse-domain form, such as `in.example-family.almirah` (use a domain you own, or your own name). It cannot be changed once a build is uploaded. It is set as `expo.ios.bundleIdentifier` in `apps/client/app.json`, and is not set yet: add it there (step 3 below), or let EAS ask for it on the first build and write it there for you.

## First build

Run these from the repo's root folder unless a step says otherwise.

```sh
pnpm install
cd apps/client
npx eas-cli@latest login          # your Expo account
npx eas-cli@latest init           # creates the project on expo.dev and writes its id into app.json
```

3. Add the bundle id and the export answer to `apps/client/app.json`, inside `"expo"`:

   ```json
   "ios": {
     "bundleIdentifier": "in.example-family.almirah",
     "config": { "usesNonExemptEncryption": false }
   }
   ```

   `usesNonExemptEncryption: false` answers Apple's export-compliance question for every build: the app uses only the encryption built into iOS (HTTPS and the Keychain). Leave it out to answer the question in App Store Connect for each build instead.

4. Build:

   ```sh
   npx eas-cli@latest build --platform ios --profile production
   ```

   It asks you to sign in to your Apple Developer account, then offers to create the distribution certificate and the provisioning profile: say yes to each. Expo keeps them for the next build. The build takes about 15 to 30 minutes; the command prints a link to follow it.

5. Upload it to TestFlight:

   ```sh
   npx eas-cli@latest submit --platform ios --latest
   ```

   The first time, it signs in to App Store Connect and creates the app record there (name "Almirah", your bundle id). Apple then processes the build for 5 to 30 minutes.

6. Commit the changes to `apps/client/app.json` (the project id and the bundle id). They hold no secret.

## Letting the family install it

There are two ways. **Internal testing** suits a few adults you trust with a place on your Apple team; **external testing** needs no team role at all.

**Internal testing** (up to 100 people, no review by Apple):

1. In [App Store Connect](https://appstoreconnect.apple.com) → **Users and Access**, invite each adult who will test, by their Apple ID email, with a role that may be an internal tester. Not every role may: Customer Support, for one, cannot be added to a testing group. Apple lists the roles in [Add internal testers](https://developer.apple.com/help/app-store-connect/test-a-beta-version/add-internal-testers/); choose the one among them that grants the least else in your account.
2. In **Apps → Almirah → TestFlight → Internal Testing**, make a group (for example "Family"), add those users, and add the build.
3. Each person installs **TestFlight** from the App Store, opens the email invitation on their iPhone, and taps **Install**.

**External testing** (for people who should have no role on your team):

1. In **TestFlight → External Testing**, make a group, add the build, and invite each person by email, or share the group's public link.
2. Apple reviews the first build sent to external testers before anyone can install it, usually within a day or two; later builds of the same version may not need it. The review needs a way in: give Apple a made-up demo Almirah it can reach, or expect questions.
3. Each person installs TestFlight and accepts the invitation, as above.
4. In the app, they scan the setup or invite QR code from the Almirah's web page, or type its address (`PUBLIC_URL`, such as `https://almirah.example.ts.net`). The phone must reach that address: with the Tailscale sidecar, each phone needs the Tailscale app on the same tailnet.

## Every new build

```sh
cd apps/client
npx eas-cli@latest build --platform ios --profile production --auto-submit
```

The build number goes up by itself (`autoIncrement`, with the version kept on Expo's side). The version people see is `expo.version` in `app.json`; raise it for a release. **A TestFlight build stops working 90 days after upload**, so make a new one at least every three months, even with no changes.

## If something fails

- **"bundle identifier is not available":** another developer has it. Choose another one.
- **The build fails installing dependencies:** the repo is a pnpm workspace. Run the same `pnpm install --frozen-lockfile` locally first. EAS uses the Node version in `eas.json` when one is given under `build.production.node`; set it to `24.x` if the build used an older one.
- **Building on your own Mac instead of Expo's:** install Xcode from the App Store, then add `--local` to the build command. It produces an `.ipa` file; upload it with `npx eas-cli@latest submit --platform ios --path <file>.ipa`.
