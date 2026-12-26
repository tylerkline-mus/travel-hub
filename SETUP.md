# Travel Hub — setup (about 20 minutes)

The app (`index.html`, `sw.js`, `manifest.webmanifest`, icons) runs from this repo on GitHub Pages.
The Sheet script lives in `apps-script/Code.gs` — that one gets pasted into Google Apps Script.

---

## 1. Make the Sheet

1. Create a new Google Sheet and name it **Travel Hub**.
2. **Extensions → Apps Script**. Delete what's in `Code.gs` and paste in the whole `Code.gs` from this folder. Save.
3. In the function dropdown at the top, choose **setup** and click **Run**. Approve the permissions prompt (it's your own script).
4. Open **View → Logs** (or the Execution log). It prints your passphrase. Copy it.
   - To choose your own instead: **Project Settings (gear) → Script Properties → TOKEN**.

Your Sheet now has four tabs: **Trips, Items, Plan, Log**. Don't rename or reorder the columns. Adding new columns on the right is fine.

## 2. Turn on place lookups (names, addresses, hours)

Without this, Maps links still save, just with less detail.

1. Go to **console.cloud.google.com**. Create a project ("Travel Hub") and set up billing. The monthly free usage covers personal use, but Google requires a card.
2. **APIs & Services → Library**. Enable **Places API (New)**.
3. **APIs & Services → Credentials → Create credentials → API key**.
4. Edit the key. Under **API restrictions**, choose *Restrict key* and tick only **Places API (New)**. Leave *Application restrictions* as **None**, because the calls come from Google's own servers via your script, not from the browser.
5. Optional but smart: under **Billing → Budgets & alerts**, set a small budget, like $5, so you'd hear about any surprise.
6. Back in Apps Script: **Project Settings → Script Properties → Add**, name `PLACES_KEY`, and paste the key.
7. Run **testPlaces** from the function dropdown. The log should show Harpa with an address and hours.

### 2b. Real routes on the map (optional)

Without this, the map connects stops with dashed straight lines. With it, you get actual walking / transit / driving paths. Each leg is looked up once and saved to the **Routes** tab, so revisiting a day costs nothing.

1. **APIs & Services → Library**. Enable **Routes API**.
2. **APIs & Services → Credentials** → your key → **API restrictions**: tick **Routes API** in addition to Places API (New). Save.
3. Run **testRoutes** from the function dropdown. The log should say `Routes OK`.

## 3. Deploy the script as a web app

1. In Apps Script: **Deploy → New deployment**.
2. Gear icon → **Web app**.
   - Execute as: **Me**
   - Who has access: **Anyone**. This is required so your phone can reach it. The passphrase is what keeps it private.
3. **Deploy**, then copy the **Web app URL** (ends in `/exec`).

### Updating the script later

1. Open https://raw.githubusercontent.com/tylerkline-mus/travel-hub/main/apps-script/Code.gs, select all, copy.
2. In Apps Script, select all of `Code.gs`, delete, paste, save.
3. Run **setup** once. It adds any new columns and tabs without touching your data.
4. **Deploy → Manage deployments → ✏️ → Version: New version → Deploy**. That keeps the same URL. (A *new deployment* would give you a new URL.)

## 4. Turn on GitHub Pages

The app files are already in this repo.

1. In the repo: **Settings → Pages**.
2. Source **Deploy from a branch**, branch **main**, folder **/ (root)**. Save.
3. After a minute or two the app is at **https://tylerkline-mus.github.io/travel-hub/**.

## 5. On your phone

1. Open that address in **Safari**.
2. Paste the **Web app URL** and **passphrase**, then tap **Connect**.
3. **Share → Add to Home Screen**. It now opens full-screen like an app, and works without signal using the last-synced copy. Anything you add offline is queued and sent when you're back online.
4. In the app's **Settings** (gear), paste your Sheet's link so it's one tap away.

---

## 6. The "Send to Trip" shortcut (save straight from Google Maps)

This puts a **Send to Trip** option in the Share menu of Google Maps, Safari, anywhere. Places go to the trip that's happening now, otherwise your next upcoming one. Move anything to another trip or Someday in the app.

> Send the details as a **JSON request body**, not inside the web address. Shortcuts mangles addresses built from inserted text (it cuts them off at the inserted part), but a JSON body arrives intact.

In the **Shortcuts** app, tap **+** and name it **Send to Trip**. Then:

1. Add **Get Text from Input**. Its input should be **Shortcut Input**.
2. Tap **ⓘ** (or the shortcut name → **Details**) and turn on **Show in Share Sheet**. Leave all input types on.
3. Add **Get Contents of URL**. URL: your Web app URL only (ending in `/exec`, nothing after it). Tap **›**:
   - **Method:** POST
   - **Request Body:** JSON, with five **Text** fields (key on the left, value on the right):

   | Key | Value |
   |---|---|
   | `action` | `add` |
   | `token` | your passphrase |
   | `trip` | `auto` |
   | `format` | `text` |
   | `text` | **Text** (from step 1) |

4. Add **Show Notification** with **Contents of URL**. It says e.g. *Saved Bjarmanes to Iceland, Autumn 2026.*

Try it: in Google Maps, open a place → **Share** → **Send to Trip**. It appears in the app after the next refresh, with name, address and hours. If nothing came through, the notification says so and nothing is added.

---

## 7. The "I'm here" shortcut (log a stop in one tap)

Two ways in, one shortcut:
- **Share a place from Google Maps → I'm here.** Logs that place to today's trip, stamped with the moment you shared it.
- **Tap it from your Home Screen, Action Button or Back Tap.** Logs where you're standing: the saved place you're at, otherwise the nearest place Google knows, otherwise the street or neighbourhood you're on (rename it in the app). "Somewhere" only if even that lookup fails.

In the **Shortcuts** app, tap **+** and name it **I'm here**. Then (details go in a JSON request body, as in §6 — never inside the address):

1. Tap **ⓘ** and turn on **Show in Share Sheet** (leave all types on). Under *If there's no input*, choose **Continue**.
2. Add **If**: *Shortcut Input* **has any value**.
3. Inside the **If** branch:
   - **Get Text from Input** (Shortcut Input).
   - **Get Contents of URL**: your Web app URL only (ending in `/exec`). Tap **›** → **Method** POST, **Request Body** JSON, Text fields: `action` = `here`, `token` = your passphrase, `format` = `text`, `text` = **Text**.
4. Inside the **Otherwise** branch:
   - **Get Current Location**.
   - **Get Details of Locations**: **Latitude**, then another for **Longitude**.
   - **Get Contents of URL**: same URL, POST, JSON, Text fields: `action` = `here`, `token` = your passphrase, `format` = `text`, `lat` = **Latitude**, `lng` = **Longitude**.
5. After **End If**, add **Show Notification** with **If Result**. It says what was logged, e.g. *Logged Kaffibarinn (Iceland, Autumn 2026).*

**Close calls (optional, recommended).** In a strip of shops your phone can't tell one storefront from the next, so the shortcut can ask instead of guessing:
- In the **Otherwise** branch's Get Contents of URL, add a Text field `ask` = `yes`.
- Replace the final **Show Notification** with: **If** *If Result* **begins with** `📍` → **Split Text** (If Result, New Lines) → **Choose from List** (Split Text, prompt "Where are you?") → **Get Contents of URL** (same URL, POST, JSON: `action` here, `token`, `format` text, `ask` yes, `lat` Latitude, `lng` Longitude, `pick` Chosen Item) → **Show Notification** (Contents of URL); **Otherwise** → **Show Notification** (If Result); **End If**.
When one place is clearly closest it still logs in one tap; when two or more are about equally close you get a short list, with **Just this spot** at the bottom.

To put it within reach: **ⓘ → Add to Home Screen**; or **Settings → Action Button → Shortcut**; or **Settings → Accessibility → Touch → Back Tap → Double Tap**. In Google Maps, it appears in the share sheet's list of apps and actions; long-press it there to move it near the front.

It logs to whichever trip is happening today (a day either side counts, for travel days). A shared place that's already saved to the trip is logged as that place (and ticked off). A second log at the same spot within half an hour doesn't log twice. It needs signal; with none, open the app and use **I'm here** there, which saves offline.


## 7b. On my way, Wandering and Back at the hotel shortcuts (one tap each)

The same three buttons as the app's bottom bar, without opening the app. Make one shortcut per button; each is a single step.

In the **Shortcuts** app, tap **+** and name it **On my way**. Then:

1. Add **Get Contents of URL**: your Web app URL only (ending in `/exec`). Tap **›** → **Method** POST, **Request Body** JSON, Text fields: `action` = `quick`, `token` = your passphrase, `format` = `text`, `what` = `onway`.
2. Add **Show Notification** with **Contents of URL**. It says e.g. *Left Kaffibarinn at 3:40pm.*

Then long-press the shortcut → **Duplicate** twice and change two things in each copy:
- **Wandering**: `what` = `wander`.
- **Back at the hotel**: `what` = `home`. (It logs tonight's stay, else last night's, linked to the booking.)

To put them within reach: **ⓘ → Add to Home Screen** for each, or add a **Shortcuts widget** to your Home Screen or Lock Screen and pick the three. One can also go on the **Action Button** or **Back Tap**, and Siri runs each by name ("Hey Siri, on my way").

**Tonight's line (optional).** One line about the day, without opening the app:

1. New shortcut, **Tonight's line**. Add **Ask for Input** (Text), prompt *One line about today?*
2. Add **Get Contents of URL** as above (POST, JSON), Text fields: `action` = `quick`, `token` = your passphrase, `format` = `text`, `what` = `night`, `text` = **Provided Input**.
3. Add **Show Notification** with **Contents of URL**.
4. To be asked every evening: **Automation** tab → **+** → **Time of Day** (say 9:30pm, Daily, **Run Immediately**) → **Tonight's line**.

A second line the same night is added under the first. Photos and sounds go on from the app's Log.

Like the app: they log to whichever trip is happening today, until 4am counts as last night, and a repeat tap is ignored. They need signal.

## 7c. Recorded walks: "Send to Travel Hub" (Open GPX Tracker → Share)

For the walks you want drawn as the real path. Record the walk in **Open GPX Tracker** (free in the App Store), then share the file into the hub. The hub works out the distance, how long you were out and the climb, keeps a simplified copy of the path, and puts it on the right day of the trip happening then.

**Make the shortcut once.** In **Shortcuts**, tap **+** and name it **Send to Travel Hub**. Then:

1. Tap **ⓘ** (bottom) → turn on **Show in Share Sheet**. Back in the editor, the first block says *Receive **Any** input from Share Sheet*: tap **Any** → tap **Clear**, then turn on just **Files**.
2. Add **Make Archive** (search "Archive"), with **Shortcut Input** as its input and format **.zip**. A walk file is mostly repeated text, so zipping makes it about ten times smaller and a long walk sends in seconds.
3. Add **Base64 Encode** with the **Archive** as its input. Tap **›** on it and set **Line Breaks** to **None**. (Get Text from Input can hand over the file's name instead of what's in it.)
4. Add **Get Contents of URL**: your Web app URL only (ending in `/exec`). Tap **›** → **Method** POST, **Request Body** JSON, add Text fields: `action` = `track`, `token` = your passphrase, `format` = `text`, and `gpxzip` = tap the field → choose the **Base64 Encoded** variable (from step 3). Make sure the Method is **POST**, the Request Body is **JSON**, and nothing comes after `/exec` in the address.
5. Add **Show Notification** with **Contents of URL**. It says e.g. *Saved your walk on Sun 1 Nov: 4.2 km (2.6 mi), out for 2 h 31 min from 1:40pm (Iceland).*

**Each walk:** in Open GPX Tracker tap **Start** when you head out. When you're back, tap **Pause** → **Save** (name it anything), open the folder icon, tap the walk, **Share**, and pick **Send to Travel Hub**.

Good to know:
- Sending the same file twice saves it once.
- Trains, buses and cars in a recording are cut out and saved as rides, so they never count as walking. Anything faster than 120 km/h is marked a train; for the rest, tap **Train**, **Bus** or **Car** on the ride in the Log.
- **Stamps**: ink the stamp in your book, then **+ Stamp** in the Log and photograph it (plain paper, stamp filling the frame). The photo goes to your Travel Hub folder in Drive; the app lifts the ink off the page for the **Stamp book**.
- Left it recording all day? Share it anyway: the hub splits it into separate walks wherever you stayed put for 45+ minutes, and drops the stray GPS jumps you get indoors. Saving after each walk still gives the cleanest result.
- If something's off, the notification says what arrived (how many characters, and how it starts), which shows whether the shortcut sent the walk or just its name.
- No signal? Save the file in Open GPX Tracker and share it later. It still lands on the day you walked.
- No shortcut? In the app's **Log**, under the day's stops, **Add a recorded walk (.gpx)** picks the file from the Files app (in Open GPX Tracker, Share → **Save to Files** first). That way works offline too.
- Pauses: anywhere you stood still for 4+ minutes is noted. A pause that matches a stop you logged sets how long you were there (and its time, if you didn't log one). Pauses of 8+ minutes you didn't log are gathered under **Fill in my day** at the top of the Log: pick a name for each one you want to keep, rate it if you like, and save them all at once.
- **The easy day:** start recording in the morning, tap **I'm here** when you think of it, share the recording at night, then **Fill in my day**. No need to log leaving anywhere.
- **A morning nudge:** Shortcuts → **Automation** → **+** → **Time of Day** (say 9am, Daily, **Run Immediately**) → **New Blank Automation** → **Show Notification**, "Start recording today".
- Your stops and the dock buttons work as before during a walk. Stops logged while a walk was recording sit on its line, and the poster draws the walk instead of guessing those legs.

---

### Google Timeline, for the days you didn't record

Google has no way to send Timeline by itself, so this stays a few taps, about once a week:

1. **Google Maps** → your profile picture → **Settings** → **Location & Privacy** (called **Personal content** in some versions) → **Export Timeline data** → **Save to Files**.
2. In Travel Hub, open the trip → **Log** → **Fill gaps from Google Timeline** and pick the file.
3. Untick any day you don't want, then save.

- It adds walks and rides for the time your own recordings don't cover, drawn fainter. Your recordings always win.
- Google exports everything it has each time. The file stays on your phone; only that trip's days go to your Sheet. Doing it again never makes duplicates.
- It works for any trip, including older ones.
- Remove a Timeline walk in the app and it stays removed.
- The **Send to Travel Hub** shortcut also understands this file, but a long history can be too big for the iPhone's share sheet, and then it stops without a message.

## 7d. Reels to places: "Reel to Hub" (screenshot → Share)

See a place in an Instagram reel? Screenshot it, share the screenshot, done. The phone reads the words off the picture and sends only those words to your Sheet. Claude works out the places at its next scheduled check, and they wait in **Saved** for Keep or ✕.

**First:** the script has to be up to date (§3, *Updating the script later*). Then in the app, **Settings → Send from a phone**, make a key called **Me** and tap **Copy key**. A key can only send screenshots and places in. It can't see or change anything.

**Make the shortcut once.** In **Shortcuts**, tap **+** and name it **Reel to Hub**. Then:

1. Tap **ⓘ** → turn on **Show in Share Sheet**. Back in the editor, the first block says *Receive **Any** input from Share Sheet*: tap **Any** → **Clear**, then turn on just **Images**.
2. Add **Extract Text from Image**, with **Shortcut Input** as its image.
3. Add **Combine Text**, with **Text from Image** as its input, combined with **New Lines**.
4. Add **Get Contents of URL**: your Web app URL only (ending in `/exec`). Tap **›** → **Method** POST, **Request Body** JSON, four Text fields:

   | Key | Value |
   |---|---|
   | `action` | `drop` |
   | `reviewKey` | the key you copied |
   | `format` | `text` |
   | `text` | **Combined Text** (from step 3) |

5. Add **Show Notification** with **Contents of URL**. It says *Sent to Travel Hub. Claude will find the places at the next check.*

**For someone else's phone:** make a key with their name in Settings. In Shortcuts, duplicate **Reel to Hub**, swap in their key, and send them that copy (long-press → **Share** → **Copy iCloud Link**). What they send shows up as "From" them. Don't send them a shortcut with your passphrase in it.

Good to know:
- Open the caption (tap **more**) before the screenshot, or pause where the name is on screen.
- Long list? Take two screenshots, select both, and share them together.
- A place that's only spoken won't come through. Add that one by hand.

---

## 7d-2. Places from Google Maps on someone else's phone: "Map to Hub"

For Susanna, or anyone with a key from §7d. They share a place from Google Maps and it lands in your **Saved** inbox right away, on the trip you're on or your next one. If you already saved it, it gets their +1. (On your own phone, use **Send to Trip**, §6. Never send that one to anyone: it holds your passphrase.)

**First:** update the script (§3, *Updating the script later*).

**Make the shortcut once, on your phone.** In **Shortcuts**, tap **+** and name it **Map to Hub**. Then:

1. Tap **ⓘ** → turn on **Show in Share Sheet**. Leave all input types on.
2. Add **Get Text from Input**, with **Shortcut Input** as its input.
3. Add **Get Contents of URL**: your Web app URL only (ending in `/exec`). Tap **›** → **Method** POST, **Request Body** JSON, four Text fields:

   | Key | Value |
   |---|---|
   | `action` | `place` |
   | `reviewKey` | their key (**Settings → Send from a phone → Copy key**) |
   | `format` | `text` |
   | `text` | **Text** (from step 2) |

4. Add **Show Notification** with **Contents of URL**. It says e.g. *Sent Fuwari to Travel Hub.*

Long-press it → **Share** → **Copy iCloud Link**, and send them the link. They tap **Add Shortcut**. Then, in Google Maps: open a place → **Share** → **Map to Hub** (it may be under **More**).

If it says *Not available from a phone key*, the script hasn't been updated yet.

---

## 7e. Steps and distance from Health, every night

**Make the shortcut once.** In **Shortcuts**, tap **+** and name it **Health to Hub**. Then:

1. **Find Health Samples**: Type is **Steps**; Start Date **is in the last 4 days**; Group by **Day**; Sort by **Start Date**.
2. **Repeat with Each** (Health Samples). Inside it, a **Text** with **Repeat Item** → *Start Date*, a space, **Repeat Item** → *Value*.
3. After End Repeat, **Combine Text** (Repeat Results, **New Lines**).
4. The same three again for **Walking + Running Distance**, with Unit **km**: Find Health Samples, Repeat with Each with its Text, Combine Text.
5. **Text**: the first **Combined Text**, a new line, the second **Combined Text**.
6. **Get Contents of URL**: your Web app URL (ending in `/exec`). Tap **›** → **Method** POST, **Request Body** JSON, add Text fields: `action` = `health`, `token` = your passphrase, `format` = `text`, `text` = the **Text** from step 5.
7. **Show Notification** with **Contents of URL**. It says e.g. *Health: 4 days saved. Tue 29 Dec: 14,418 steps, 10.5 km (6.5 mi).*

**Every night:** **Automation** tab → **+** → **Time of Day** (say 9:45pm, Daily, **Run Immediately**) → **Health to Hub**.

- An iPhone only hands over Health data while it's unlocked. If it's locked at that moment the shortcut fails, and the next night's run fills the gap, since it always sends the last 4 days.
- Only days on a trip are kept. They go into that day's **How far** card; anything you typed about rides stays.
- To catch up a whole trip, copy the list and paste it in the app: Log → the **How far** card → **Paste many days from Health**.

## How the pieces talk

- **The app** reads everything from the Sheet when it opens and writes each change back. It keeps a copy on the phone for offline use.
- **The Sheet** is the record. You can edit cells directly: fix a typo, paste rows, add notes. The app picks it up on the next open.
- **The `id` column** is how the app knows which row is which. Don't change existing IDs. If you add a row by hand, give it any unique short ID (e.g. `it_hand01`) so the app can edit it later.
- **Deleting a trip** sends its places back to Someday rather than deleting them.
- **Recorded walks** are rows in the **Tracks** tab: the day, times, distance, minutes out (and moving), climb, and the path as an encoded polyline (the same format as the Routes tab). Rename one or add a note in the app; delete the row to remove it.
- **Carousels** you make (Log → **Make a carousel**) are rows in the **Carousels** tab, so they're on any phone or computer you open the app on. Photos you add from your phone go to the trip's folder in Drive.
- **Photos, sounds and souvenirs** you keep with a stop are rows in the **Artifacts** tab; the files themselves go to a **Travel Hub** folder in your Google Drive (one folder per trip), private to you. The app loads them back through the script and keeps a copy on the phone. The first time the script saves a file, Google asks for Drive permission — run **testDrive** once from the editor to get that out of the way. Deleting a stop sends its files to the Drive trash.

## Next steps (step 2)

Map view of a trip, drag-to-day planning, and hours-aware day suggestions.
