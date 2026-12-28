# Secretary Bot: User Manual

Everything your bot can do, in one place. For installing it, see [SETUP-GUIDE.md](SETUP-GUIDE.md).

The bot lives in your Telegram (and optionally LINE) chat. Most of the time you don't need commands: **just talk to it**,
send a photo, a file, a voice note or your location, and it works out what to do. Commands are shortcuts.

In Telegram, tap the **/** button for the command menu. Send `/help` for a short summary.

---

## Contents

1. [Talking to the bot](#1-talking-to-the-bot)
2. [Command quick reference](#2-command-quick-reference)
3. [Secretary: to-dos, reminders, memories](#3-secretary-to-dos-reminders-memories)
4. [Google: Calendar, Gmail, Tasks, Drive, Docs, Sheets, Contacts](#4-google-calendar-gmail-tasks-drive-docs-sheets-contacts)
5. [Maps and places](#5-maps-and-places)
6. [News](#6-news)
7. [Weather and air quality](#7-weather-and-air-quality)
8. [Briefings and automatic messages](#8-briefings-and-automatic-messages)
9. [Money: spending and budgets](#9-money-spending-and-budgets)
10. [Food diary and body](#10-food-diary-and-body)
11. [Samsung watch and health history](#11-samsung-watch-and-health-history)
12. [Japanese: WaniKani, kanji and word of the day](#12-japanese-wanikani-kanji-and-word-of-the-day)
13. [Personality, preferences and roleplay](#13-personality-preferences-and-roleplay)
14. [Voice](#14-voice)
15. [AI models, thinking effort and costs](#15-ai-models-thinking-effort-and-costs)
16. [Your data: where it's kept, backups, export](#16-your-data-where-its-kept-backups-export)
17. [Settings file (.env) reference](#17-settings-file-env-reference)
18. [Privacy and safety](#18-privacy-and-safety)
19. [Troubleshooting](#19-troubleshooting)
20. [Hermes: tasks on your server](#20-hermes-tasks-on-your-server)
21. [The Runa app (web app / PWA)](#21-the-runa-app-web-app--pwa)

---

## 1. Talking to the bot

| You send | What happens |
|---|---|
| **A message** | It answers, and uses its tools when needed: it searches the web, checks your calendar, sets a reminder, logs food or spending. |
| **A photo of food or a drink** | It estimates calories and macros and adds them to your food diary. |
| **A payment / transfer slip** | It reads it and logs the spending (see [Money](#9-money-spending-and-budgets)). Several slips at once are fine. |
| **Any other photo** | It describes it, reads text in it, or translates it (e.g. a Japanese sign or menu). |
| **A voice note** (Thai, English, Japanese…) | It transcribes and translates it, then replies. Any to-dos or reminders you mention are created. |
| **A file**: PDF, Word (.docx) or text | It reads it, so you can ask about it ("what's the total on this invoice?"). Up to about 15 MB. Password-protected PDFs (most bank e-statements) are opened with your saved birth date or passwords: see [Locked bank statements](#91a-locked-bank-statements). |
| **Your location** | It becomes your weather city, and it can find places near you. |

Examples:
- "Remind me at 9pm to do my reviews"
- "Do I have time for the dentist tomorrow afternoon?"
- "Draft an email to sarah@example.com about the Q4 deck"
- "What's the latest on the Thai economy?"
- "How has my sleep changed this year?"
- "How much did I spend on food last month?"

It replies in the language you write in, unless you set a preference (see [Preferences](#132-standing-preferences)).

It remembers the recent conversation. `/reset` forgets the conversation but keeps memories, to-dos and reminders.

---

## 2. Command quick reference

### General
| Command | What it does |
|---|---|
| `/help` (or `/start`) | Short summary of everything |
| `/status` | Checks every connection (AI, Google, Maps, WaniKani…) |
| `/reset` | Forget this conversation (memories, to-dos and reminders stay) |
| `/id` | Shows your user id and this chat's id (needed in setup) |

### Secretary
| Command | What it does |
|---|---|
| `/reminders` | Your reminders, with what you've marked done (✅ buttons to tick off today); `/reminders cancel 12` cancels #12 |
| `/todo` | Show your to-do list |
| `/add <task>` | Add a to-do, e.g. `/add Call the dentist` |
| `/done <id>` | Mark a to-do done, e.g. `/done 12` |
| `/clear` | Clear the whole to-do list |

### Google
| Command | What it does |
|---|---|
| `/calendar [days]` | Upcoming events across all your calendars (default today; up to 31 days) |
| `/inbox` | Unread Gmail (Primary tab) |
| `/mail <search>` | Search Gmail, e.g. `/mail from:ken contract newer_than:14d` |
| `/gtask` | Show Google Tasks; `/gtask <title>` adds one |
| `/gdone <number or words>` | Tick off a Google Task |
| `/drive [search]` | Recent or matching Google Drive files |
| `/places <what>` | Find places, e.g. `/places ramen near Asok` |
| `/commute` | "Leave by" alerts before calendar events with a place; `/commute from <address>`, `mode transit`, `buffer 15`, `off`/`on` |

### News, weather and briefings
| Command | What it does |
|---|---|
| `/news [topic]` | News digest of your watchlist, or one topic |
| `/topics` | Show your news watchlist |
| `/addtopic <topic>` / `/removetopic <topic or number>` | Change the watchlist |
| `/brief` | Morning briefing now |
| `/weather [city]` | Today's weather and air quality |
| `/forecast [city]` | 7-day forecast |
| `/weekend [city]` | Weekend planner |
| `/setcity <city>` | Set your home city for weather and places |

### Money
| Command | What it does |
|---|---|
| `/budget` (or `/money`) | This month's spending by category against your budget |
| `/pdfpass` | Birth date and passwords for locked bank statements: `/pdfpass birthday YYYY-MM-DD`, `/pdfpass add <password> <bank>`, `/pdfpass remove <bank>` |
| `/budget last` | Last month |
| `/budget list` | Recent transactions with their numbers |
| `/budget set 20000` | Monthly budget (`0` removes it) |
| `/budget set food 6000` | Budget for one category (`0` removes it) |
| `/budget start 25` | Budget month runs payday to payday (from the 25th) |
| `/budget edit 12 food` | Change a transaction's category |
| `/budget paid 12 card KTC x1234` | How it was paid: `card` (and which card), `bank`, `wallet` or `cash` |
| `/budget cards` | What's on each credit card since its last bill payment |
| `/budget loan Car loan 12500 due 15 owed 380000 until 2029-06` | Save a loan for instalment reminders (`owed`, `until` and `remind 5` are optional); `/budget loans` lists them, `/budget loan Car loan off` forgets one |
| `/budget payee GameCo, GAMEPAY 3000` | A monthly limit at some shops (any of the names); `/budget payees` lists them, `/budget payee GameCo off` removes one |
| `/budget month [2]` | How last month went (or the month before), against the month before it |
| `/insights` | Patterns across your sleep, steps, spending and food, and your routines (section 9.5) |
| `/subscriptions` | Your subscriptions and charges that repeat, with the next charge and the total per month; `/subscriptions add Netflix 419 5` saves one (reminded the evening before), `/subscriptions remove Netflix` forgets it |
| `/budget account ttb x1234 52300` | Track what's in an account (bank, e-wallet or cash); `/budget accounts` lists them, `/budget account ttb x1234 off` stops tracking one |
| `/budget card KTC x1234 statement 5 due 25` | A card's statement and due days, for bill reminders (`remind 5` to start 5 days before; `/budget card KTC off` forgets them) |
| `/budget remove 12` | Delete a transaction |
| `/budget scan [days]` | Read receipts, card alerts, bills and salary from Gmail (default 30 days) |

### Food, body and health
| Command | What it does |
|---|---|
| `/food` | Today's food and calories (`/food yesterday`, `/food 2026-11-01`) |
| `/fooddb` | Your personal food database (barcodes, labels, your corrections); `/fooddb <words>` searches, `/fooddb remove <#>` |
| `/food remove <id>` | Delete a food entry |
| `/water [amount]` | Water today with quick-add buttons; `/water 2 glasses`, `/water undo`, `/water goal 2500` |
| `/bmi` | BMI, BMR, daily burn and calorie target |
| `/profile` | Your body profile (and how to change it) |
| `/weight 65.5` | Log today's weight; `/weight` alone shows recent weights |
| `/fast` | Intermittent fasting: how long you've fasted, the last 7 days and your streak |
| `/fast start [HH:MM]` · `/fast end [HH:MM]` | Mark your last bite, or breaking your fast, without logging food (`/fast undo` removes the last mark) |
| `/fast plan 16:8 12:00` | Set a plan (14:10, 16:8, 18:6, 20:4, omad) and when your eating window opens; `/fast plan off`, `/fast reminders off` |
| `/health [days]` | Watch data for the last days (default 2, up to 14) |
| `/healthimport` | Import a Samsung Health export from Google Drive (`/healthimport status` shows progress) |
| `/healthconnect` | Import the newest Health Connect export from the NAS folder now (it also runs every night) |

### Japanese
| Command | What it does |
|---|---|
| `/review [count]` | Do your WaniKani reviews in the chat (default 10); `/review stop` ends; `/review daily 12:00 20:00 5` starts them by themselves |
| `/kanji` | Kanji of the day |
| `/word` | Japanese word of the day |
| `/jlpt N4` | Level for kanji/word of the day when WaniKani isn't connected (N5–N1) |
| `/lessons [word]` | Lessons the bot taught you; `/lessons forget <id>` deletes one |
| `/quiz [topic or #id]` | Quiz on past lessons (due ones first); `/quiz daily 20:00` every day, `/quiz daily off` |

### Personality, preferences, roleplay
| Command | What it does |
|---|---|
| `/persona` | Choose a personality, or `/persona <description>` for your own; `/persona off` resets |
| `/name <name>` | Rename the bot, e.g. `/name Mali` |
| `/prefs` | Your standing preferences |
| `/prefs add <text>` / `/prefs remove <n>` / `/prefs clear` | Change them |
| `/character` | The bot's looks, birthday, likes, dislikes and quirks; `/character add likes …` edits it |
| `/draw <scene>` | A picture of the bot's character; `/draw style …`, `/draw look` |
| `/roleplay` | Pick a scene, or `/roleplay <description>`; `/roleplay end` stops |

### Voice
| Command | What it does |
|---|---|
| `/voice off` / `/voice notes` / `/voice always` | When to answer with a spoken voice message |
| `/say` (reply) | **Reply to any message with `/say` or 🔊** and I read it aloud; `/say` alone reads my last reply |
| `/say <text>` | Speak any text, e.g. `/say おはようございます` |
| `/voicestyle` | How the voice speaks: ready-made styles (cute, anime heroine, gentle, energetic, calm) or your own words, e.g. `/voicestyle shy and sweet, high-pitched`; `/voicestyle off` |
| `/voices` | Hear 8 cute female voice samples (Japanese + Thai) in one go, then tap one to use it; `/voices more` for 6 more |
| `/ttsvoice th Leda` / `/ttsvoice ja Autonoe` | A different voice for Thai and for Japanese (`/ttsvoice ja off` to undo); `/ttsvoice Leda` sets one voice for all |
| `/ttsvoice` | Pick the speaking voice with buttons (plays a sample); or `/ttsvoice Sulafat` for any of Gemini's 30 voices |
| `/translate <language>` | Which language voice notes are translated into |

### Settings and costs
| Command | What it does |
|---|---|
| `/settings` | Buttons for AI model, thinking effort and voice translation |
| `/model <id>` | Switch model directly, e.g. `/model claude-sonnet-5-5` |
| `/effort low\|medium\|high` | How hard the AI thinks |
| `/stats` | AI usage and cost (today, this week, this month); `/stats bill` the real Google Cloud bill, `/stats bill credit <amount> <YYYY-MM-DD>` the credit you got |
| `/limit` | Daily spending limits in USD, with buttons; `/limit gemini 3`, `/limit claude warn 1`, `/limit all 5`, `/limit gemini off`, `/limit reset` |
| `/cleanup` | Archive old usage logs now (also runs every night) |
| `/export` | Download all your data as a .zip |
| `/undo` | Bring back something Runa deleted in the last 24 hours (memories, food, drinks, transactions, preferences, lessons) |
| `/backup` | Encrypted backup of everything to Google Drive now (it also runs weekly by itself); `/backup status` shows the last one |

### Hermes (your server)
| Command | What it does |
|---|---|
| `/hermes <task>` | Send a task straight to Hermes, e.g. `/hermes check free disk space` |
| `/hermes deep research <topic>` | Deep research mode: a long report with sources (see [Hermes](#20-hermes-tasks-on-your-server)) |
| `/hermes` | What Hermes is doing, with ⏹️ Stop buttons |
| `/hermes stop <n>` | Stop task number n |

---

## 3. Secretary: to-dos, reminders, memories

**To-dos.** Use `/add`, `/todo` and `/done`, or say "add buy rice to my list" or "what's on my list?".

**Reminders.** Say it in plain words:
- "Remind me at 9pm to do my reviews"
- "Remind me every Monday at 8 to submit my timesheet"
- "Remind me tomorrow morning to call mum"

Reminders can repeat daily, on weekdays, weekly or monthly. Ask "what reminders do I have?" to see them, or "cancel the timesheet reminder".

**Reminders that keep coming back until you've done it** (vitamins, medicine, watering the plants):
- Say "remind me to take my vitamins every day at 9, every hour until I've taken them". You can also pick how often and when to stop for the day ("every 2 hours, not after 22:00"); the default is every hour until 21:00.
- Each reminder has a **✅ Done** button. Tap it, or just tell the bot ("I took my vitamins"). It stops reminding for the rest of the day and starts again at the first time the next day.
- Every day you mark it done is recorded, so "did I take my vitamins this week?" gets a real answer. `/reminders` lists your reminders with today's status and the days done in the last two weeks.
- Missed a tap? Tell it about earlier days ("I took them Monday and Tuesday too") and it records those days, up to 120 days back.
- Changing a reminder (time, how often) keeps its record, and so does cancelling it: `/reminders` still shows the days done.
- Older reminders set up before this (plain repeating ones) have no record. To switch, ask the bot to cancel the old vitamin reminders and set a new one as above.

**Memories.** The bot saves lasting facts about you ("my sister's name is Ploy", "I'm allergic to shrimp") and uses them later.
- Say "remember that…" to save something on purpose.
- Say "forget that…" to remove something.
- Ask "what do you remember about me?" to see the list.

---

## 4. Google: Calendar, Gmail, Tasks, Drive, Docs, Sheets, Contacts

Needs Google connected (SETUP-GUIDE Part 3). Just ask in plain words; the AI uses these:

| Service | What it can do |
|---|---|
| **Calendar** | Lists events from all your calendars (own, shared, family). It can also create, move or delete events: "Put lunch with Ken on Friday at 12". Deleting waits for you to tap 🗑️ Delete. |
| **Gmail** | Searches and reads email, lists unread mail, and writes **drafts**. It never sends email itself, and only drafts to addresses you gave it. |
| **Google Tasks** | Lists, adds and completes tasks. |
| **Drive** | Searches and reads files: Docs, Sheets, PDFs, text. |
| **Docs** | Creates a document or adds to one: "Write my meeting notes into a new doc". |
| **Sheets** | Reads, adds rows, creates spreadsheets: "Add today's expenses to my budget sheet". |
| **Contacts** | Looks up people: "What's Ken's email?" |

---

## 5. Maps and places

Needs `GOOGLE_MAPS_API_KEY`.
- **Places:** `/places ramen near Asok`, or "find a quiet café near me" after sharing your location.
- **Travel time:** "How long to Suvarnabhumi by car at 6pm?" It knows driving, motorbike, walking, cycling and public transport.
- **Time to leave:** for calendar events with a place in the next few hours, Runa checks the travel time with live
  traffic and messages you about 10 minutes before you need to set off ("🚗 Leave by 14:20 for Dentist at 15:00:
  30 min by car, plus 10 min to spare"), or "⏰ Leave now" if it's already late. Online meetings (Zoom, Meet, Teams,
  links), all-day events and places under 5 minutes away are skipped. Each event gets one message.
  - It starts from the location you shared in the chat in the last 3 hours, otherwise from your saved address:
    `/commute from <address>` (or tell Runa "I usually leave from home, <address>").
  - `/commute` shows the settings; `/commute mode transit` (drive, transit, walk, bicycle, motorbike),
    `/commute buffer 15` (minutes to spare), `/commute off` / `on`.
  - The key needs the **Routes API** enabled. Each event costs a few route lookups (about US$0.01 each).

---

## 6. News

- `/news` gives a digest of your watchlist (2–3 key stories per topic); `/news <topic>` gives one topic.
- `/topics`, `/addtopic Renewable Energy` and `/removetopic 2` manage the watchlist.
- You can also ask anything current: the AI searches the web and reads pages.

---

## 7. Weather and air quality

- `/weather` gives today's weather and air quality, with advice on umbrellas, masks, UV and what to wear.
- `/forecast` gives 7 days, and `/weekend` plans the weekend around the weather.
- Your city is set by `/setcity`, or by sharing your location; otherwise `WEATHER_CITY` is used.
- **Air quality alert:** if `AQI_ALERT_THRESHOLD` is set (e.g. 100), you get one alert a day when US AQI goes above it.

---

## 8. Briefings and automatic messages

These go to the chats listed in `BOT_NOTIFY_CHATS`. Times are in your time zone; set a time to empty to turn that message off.

| When (default) | Message | Setting |
|---|---|---|
| 07:00 | Weather and air quality | `WEATHER_TIME` |
| 08:00 | **Morning briefing**: weather, today's calendar, important unread email, tasks, news, food diary, fasting, money, sleep and steps, WaniKani | `BRIEFING_TIME` |
| 12:00 | Kanji and word of the day | `JAPANESE_TIME` |
| Friday 16:00 | Weekend planner | `WEEKEND_PLANNER_TIME`, `WEEKEND_PLANNER_DAY` |
| 21:00 | Money check: new transactions found in Gmail, budget warnings | `MONEY_CHECK_TIME` |
| 03:00 | Nightly cleanup: old usage logs archived, recent watch days saved to history | `CLEANUP_TIME` |
| Any time | Your reminders | — |
| Hourly | Air quality alert (if over your threshold, once a day) | `AQI_ALERT_THRESHOLD` |
| Hourly | New smart-scale weigh-ins copied into your weight history | — |
| Chosen hour | WaniKani nudge if reviews are waiting (optional) | `BOT_DAILY_NUDGE_HOUR` |
| Your eating window | Fasting: window open, and 30 minutes before it closes (with a fasting plan) | `/fast plan 16:8 12:00`, `/fast reminders off` |

Send `/brief` to get the morning briefing any time.

---

## 9. Money: spending and budgets

### 9.1 Logging spending
- **Send payment slips** from any bank app, PromptPay, เป๋าตัง or e-wallet. Several at once is fine: an album in Telegram or a set of images in LINE becomes one message. For each slip it reads:
  - the date (it converts the Buddhist year, 2569 → 2026) and time
  - the amount you actually paid
  - the shop or person paid
  - the account it came from
  - the reference number
- **Duplicates are skipped:** a slip sent twice, or an email about a payment already logged, isn't counted again.
  Thai bank slips carry a small QR code holding the bank and the transfer's own reference number. The bot reads it on
  the NAS (no AI) and keeps it with the entry. A screenshot and the bank's saved image of the same transfer are
  recognised as one, and Runa tells you which entry it already is. (The QR doesn't hold the amount: that still comes
  from the slip itself.)
  Identical rows in one slip set or statement (say, five ฿3,000 top-ups on one day) are separate purchases and are all logged; sending the same statement again adds nothing new.
- **Card statements** (a photo or a PDF): it logs every purchase on it, using each row's transaction date (not the posting date) and reading the year 69 as 2569 = 2026.
  Just send the file: a slip, receipt or statement sent on its own is logged (and a statement checked) straight away, without Runa asking first.
  To add instructions, type them in the caption field when you attach the file (in Telegram, under the photo or file before sending).
  Purchases already logged from a slip or card alert are recognised (same amount, a day either side, same shop or card) and skipped; if the earlier entry didn't say which card, the statement fills it in.
  Payment rows (PAYMENT, ชำระเงิน) are skipped, since the bill payment is logged from your bank slip; fees and interest go under fees.
- **Statement check:** after logging a card or bank statement, Runa checks it against the log row by row. The bot does the
  matching itself: the same amount within 3 days, the same shop preferred. She then tells you:
  - **rows that still aren't logged** (and logs them);
  - **logged entries that aren't on the statement**: maybe on the next one, on another card, a duplicate or a wrong
    amount. She asks before changing anything;
  - whether the statement's total agrees with its rows (an earlier balance, interest or fees can make it differ).

  A **card statement's** amount to pay, due date and minimum are kept for the bill reminder (9.3a). If the card's
  statement and due days weren't set, they're set from the statement. A **bank statement's** closing balance resets a
  tracked account (9.3c) and says how far the log was off.
- **Your slips and statements are kept** on the NAS (`data/receipts/`) with the transactions read from them. A 📎 on a transaction in the app's Money screen opens its slip or statement, and Runa can look at it again ("check #34 against its slip"). A file is deleted when the last transaction read from it is deleted. Photos you send for anything else (food, signs) aren't kept.
- **Co-pay schemes** (ไทยช่วยไทย 60/40 and similar): it logs what you paid and notes how much the scheme paid for you.
- **Just tell it:** "haircut 350", "paid the electricity bill 1,240", "salary came in, 45,000".
- **Unclear transfers:** it logs a transfer to a person or company and asks what it was for. Answer ("that was rent") and it fixes the category.
- A slip from a restaurant is **not** added to your food diary unless you ask.

### 9.1a Locked bank statements
Most banks send statements as PDFs locked with a password, usually your birth date. Each bank writes it its own way: day-month-year or month-day-year, Christian or Buddhist year, 4 or 2 digits.
- **Save your birth date once:** `/pdfpass birthday 1990-05-17` (a Buddhist year such as 2533 works too), or in the app: Settings → PDF passwords. Runa tries every way of writing it, and remembers which way opened each bank's files (by the file name), so next time that one is tried first. `/pdfpass` shows what's saved and what she has learned.
- **Other passwords** (an ID-card number, a code the bank chose): `/pdfpass add <password> <bank>`.
- **If nothing opens a file**, she says so. In Telegram or LINE, save the right password then and she opens the waiting file at once (within 30 minutes); in the app, add it in Settings and send the file again.
- The PDF is opened on the NAS (with qpdf, part of the Docker image). The passwords stay in `data/store.json` on the NAS: they are never sent to the AI, never shown back in full, and left out of `/export`. Delete your `/pdfpass` message from the chat afterwards if you like.
- **Dates on statements:** most Thai banks write DD/MM/YY, some MM/DD/YY. Runa works out each bank's order from the statement period, remembers it, and asks if it's still unclear.

### 9.2 Categories
| Spending | | Income | Not counted as spending |
|---|---|---|---|
| 🍜 food | 🏠 housing | 💼 salary | 🏦 savings (savings, cooperatives, investing) |
| 🛒 groceries | 🛡️ insurance | 💰 income | 🔁 own (between your own accounts) |
| ⛽ transport (fuel, taxi, BTS) | 👪 family (family, gifts, merit) | ↩️ refund | 💳 card_payment (paying the credit card bill) |
| 🛍️ shopping | 🧾 fees (fees, tax, interest) | | |
| 🏛️ loan (car, house, personal loan instalments) | | | |
| 💡 bills (utilities, phone, internet) | ↔️ transfer (to people) | | |
| 🔁 subscriptions | 📦 other | | |
| 💊 health | | | |
| 📚 education | | | |
| 🎬 fun | | | |
| ✈️ travel | | | |

Thai words work in commands too, e.g. `/budget set อาหาร 6000`.

### 9.3 Budgets and reports
- `/budget set 20000` sets the monthly budget; `/budget set food 6000` sets one category.
- `/budget` shows how much you've spent and what's left (with a per-day amount), each category against its limit, income, money moved to savings, and how much co-pay schemes saved you.
- `/budget start 25` makes the budget month run from payday to payday.
- **Warnings** come at 80% and 100% of any budget, once each per month: right after logging, and in the 21:00 check.
- **Limits at some shops:** for spending that isn't a whole category, e.g. game top-ups:
  - set one with `/budget payee GameCo, GAMEPAY 3000`, by telling Runa ("no more than 3,000 a month on GameCo"),
    or in the app (Money → 🎯 Shop limits). Any of the names in a payee or note counts;
  - `/budget` and `/budget payees` show each one against its limit, with the same 80% and 100% warnings;
  - `/budget payee GameCo off` removes it.
- **Month summary:** in the first days of a new budget month, the evening check also sends how the last month went:
  - spending against the budget and the month before, income and net;
  - the main categories with their change, and what went up the most;
  - the three biggest expenses, shop limits, and how each tracked account moved;
  - your repeating charges.

  `/budget month` shows it any time (`/budget month 2` for the month before), or ask "how did last month go?". In the
  app: Money → 📊 Month summary.
- **Repeating charges:** `/subscriptions` (or "what subscriptions do I have?") lists what's charged every month or year:
  - it's worked out from the log: the same payee and about the same amount, about a month (or a year) apart;
  - each one shows the next expected charge, plus the total per month and per year;
  - ones that seem to have stopped are listed separately;
  - shops you visit often aren't counted, nor are charges off a regular cycle (two within three weeks, or most gaps
    not about a month);
  - in-game purchases aren't counted: notes naming different items (a pass, then a lucky bag), or gems, diamonds and
    other game currency.
  - **Not a subscription?** Tell Runa ("that's not a subscription"), send `/subscriptions remove <name>`, or tap ✕ next
    to it in the app. It won't be listed or reminded about again. Saving it as a subscription later brings it back.

  In the app: Money → 🔁 Repeating charges.
- **Tell her your subscriptions:** "I pay Netflix ฿419 on the 5th", "iCloud ฿1,200 every year on 10 June", or
  `/subscriptions add Netflix 419 5` (a yearly one with its next date: `/subscriptions add iCloud 1200 2027-06-10 yearly`).
  In the app: Money → 🔁 → ＋ Add a subscription.
  - **Several at once:** paste a list, one per line after `/subscriptions add`, each as name, amount, a charge date
    (`YYYY-MM-DD` or a day of the month), and `yearly` for yearly ones:
    ```
    /subscriptions add
    Netflix 419 2026-12-05
    iCloud 1200 2027-06-10 yearly
    ```
  - Saved ones show with 📌, their charge day and the last charge found in the log. They count in the totals from the
    start, without waiting for two charges.
  - `/subscriptions remove Netflix` forgets one.
- **Reminders:** the evening before a charge, the money check says what's charged tomorrow. This covers the ones you
  saved, and the ones found in the log on their expected day (marked "likely"). There's no reminder if that charge is
  already logged.
- **New ones:** when the log shows a new repeating charge, the evening check tells you once. The ones already there when
  this started aren't announced.
- The morning briefing includes yesterday's spending and the month so far.
- **Totals for one shop or card:** ask "how much did I spend at Grab this month?" or "what's on my KTC card?". Runa filters the log by shop or card and quotes the exact count, total and per-day amounts worked out by the bot (it never adds the numbers up itself), with every matching transaction listed so you can check them. Amounts read from a picture that aren't logged are added up the same way. Any reply that lists amounts and states a total is also checked by the bot: if a total looks wrong, the AI reads which amounts it adds up (so subtotals, averages and figures quoted from a statement aren't mistaken for items), the bot adds those up exactly, and only if they really don't match is a 🧮 correction with the right sum added under it. She only answers about spending from what's logged; if it isn't logged she says so and asks for the slip or statement.

### 9.3a Credit cards and how you paid
- **Each purchase counts once, when you make it.** Paying the card bill later is 💳 card_payment, which isn't spending
  (it shows under "Not counted as spending"). When you mention a bill payment, say it's the card bill: "paid the KTC bill
  12,400".
- Every spending entry notes **how it was paid**: 💳 credit card (and which card), 🏦 bank / QR (transfers, PromptPay,
  debit cards), 📱 e-wallet (TrueMoney, prepaid cards like Starbucks) or 💵 cash. Slips are bank or e-wallet; card alerts
  and receipts often show the card. When Runa can't tell, she asks in one short question.
- `/budget` adds a **Paid with** line (with a total per card) and, for each card, what's been logged on it since its last
  bill payment. `/budget cards` shows just the cards.
- **Checking the bill:** when a card bill payment is logged, Runa compares it with the purchases logged on that card since
  the payment before. A difference can be fine (purchases after the statement date, interest or fees) or mean something
  wasn't logged.
- **Other currencies:** a purchase in dollars (or any other currency) paid by card, bank or e-wallet ("paid $4.50 with
  my KTC card") is logged in baht at the day's reference rate, with the dollars shown beside it, so it counts on the card
  and in your budget. The bank's own rate and fees differ a little: when you send the statement, its real baht amount
  replaces the estimate. Cash spent abroad stays in its own currency. For an older entry still in dollars, tell Runa
  "convert #12 to baht" (today's rate) or "#12 was ฿155".
- Cards are matched by their last 4 digits (or the issuer's name when there are none), so "KTC x1234" and
  "KTC VISA ****1234" are the same card.
- Fix one with `/budget paid 12 cash`, `/budget paid 12 card UOB x5678`, by telling Runa, or in the app.
- **Statement and due days:** tell Runa "KTC x1234 closes on the 5th, due on the 25th", use
  `/budget card KTC x1234 statement 5 due 25`, or tap 🗓️ under the card in the app. Then:
  - **Bill reminders** come with the evening money check, from 3 days before the due date (`remind 5` for 5 days),
    with the amount logged on that statement. Once Runa has read the bank's statement, they use what the bank asks for,
    with the minimum, and count part payments ("฿1,000 paid so far, ฿1,200 left"). Without a bank statement, Runa
    estimates what's left from logged purchases minus refunds and payments. Reminders stop when the balance is covered.
    Overdue warnings last up to a week and stop when the bank's minimum is paid.
  - **Bill checks** compare a payment with the purchases on the statement it pays (purchases up to and including the
    statement day). Purchases made after the statement closed go on the next one, so they no longer show as a mismatch.
  - `/budget`, `/budget cards` and the app show each card's latest statement (amount, due date, paid or not) and what's
    on the next one so far. In the app, tap a card's name to see the entries behind those totals (on the statement, on
    the next one, and bill payments since), each with its date, number and 📎 receipt when one was kept.
  - **Only the total?** If you just have a bill's amount and due date (an app notification, a summary, a pay-later
    bill), tell Runa or send a picture of it: she saves that bill on the card, which then shows it in the app and gets the
    usual bill reminder. A card she hasn't seen before gets its statement and due days from that bill.
  - **Ask about a card's bill** ("is my KTC bill paid?", "how much do I owe on my store card?"): Runa looks up the card's last
    two statements, the payments logged against each and what's left in one step, so the answer comes quickly.
  - A day past the end of the month counts as the last day (the 31st in February is the 28th or 29th).

### 9.3b Loans
- A loan instalment (car, house, personal loan) is **spending**, in 🏛️ loan: what the loan bought was never logged, so
  the instalment is what counts. (A credit card bill is different: its purchases were already counted.)
- **Save a loan** by telling Runa ("car loan with KBank, ฿12,500 on the 15th, ฿380,000 left, last payment June 2029"),
  with `/budget loan Car loan 12500 due 15 owed 380000 until 2029-06`, or in the app (Money → Loans → ＋ Add a loan).
  Only the instalment and due day are needed.
- **Reminders** come with the evening money check, from 3 days before the due date (`remind 5` for 5 days), until a
  payment for that loan is logged; after the due date, an overdue warning for up to a week. A payment made up to 20 days
  early or 10 days late counts for that month.
- **What's left:** with the amount owed, each payment logged for the loan lowers it. When the slip or statement shows
  the interest part, Runa notes it and only the principal comes off; otherwise the whole payment does, and the estimate
  of payments left doesn't count interest. With the last month, payments left are counted to it. Update the amount owed
  any time from your statement ("the car loan is at ฿351,200 now").
- `/budget`, `/budget loans` and the app show each loan's instalment, whether this month's is paid, due soon or overdue,
  and what's left. In the app, a loan payment's menu says which loan it paid.
- **Cash cards and other revolving credit** (you pay what you like each month): tell Runa "my cash card has ฿50,000
  owed at 25% a year, I pay about ฿3,000 a month, due on the 5th", or tick **Revolving** in the app's loan form and give
  the interest rate. Interest then builds up by the day on what's owed, and each payment logged for it pays the interest
  first, as the bank does. Runa shows **when it's paid off at your current pace** (and the interest on the way), warns
  if your payment doesn't even cover the interest, and answers "what if I pay ฿5,000 a month?" or "how much to finish in
  a year?". Update the amount owed from your statement now and then: the bank's own figures differ a little.
  - **Also saved as a card** (same name, e.g. the loan "Flash" and the card "Flash x1234", for its statements): a
    payment logged either way counts for both. If several cards share a name, include the last four digits in the
    loan name to identify the right one. When the card has a bill reminder, it covers the loan too. Otherwise the
    loan's own reminder still applies.
- **Interest rate on any loan:** give it (% a year) and the payoff projection includes interest.

### 9.3c Account balances
Tell Runa what's in an account and she keeps track of it: "my ttb account has 52,300", "TrueMoney 850", "I have 1,200 cash".
- From then on, every transaction logged **from** that account lowers it and every one **into** it raises it: spending and bills paid from it, salary and refunds into it, and card bills paid from it. A move between your own accounts lowers one and raises the other. Credit card purchases don't touch a bank account (the card bill does, when you pay it).
- Accounts are matched by the last digits on the slip ("xxx-x-x1234-x" is "ttb x1234"), or by the bank or wallet name. "Cash" follows everything paid in cash.
- **When a slip, alert or email shows the balance left** (ยอดคงเหลือ), she takes it as the new balance, so the tracking corrects itself.
- **Tell her the balance again any time** to correct it: she says how far the log was off, i.e. spending, fees or income that was never logged.
- `/budget` and her money summaries show what's in each account and the total; `/budget accounts` lists them, `/budget account ttb x1234 52300` sets one, `/budget account ttb x1234 off` stops tracking it. In the app: Money → 🏦 Accounts.
- The balances are worked out from what's logged, so they're only as complete as the log.

### 9.4 From your email
- `/budget scan` (or `/budget scan 90`) reads Gmail for:
  - receipts and e-receipts
  - card purchase alerts
  - transfer and bill-payment notices
  - subscription charges
  - salary notices
- It also checks new email every evening at 21:00. Each email is read only once.
- **Limits:** it reads only what's written in the email. Password-protected PDF statements can't be read, and some banks don't email every transfer, so slips remain the main source.

---

### 9.5 Patterns and routines (/insights)

Runa looks at the last 90 days of sleep, steps, everyday spending (food, shopping and fun) and food, and points out:

- **Links**, for example "after nights under 6 hours you spend about ฿X a day, against ฿Y after 7 hours or more",
  weekends against weekdays, a weekday you spend most on, or how much you sleep after active days. The bot works out
  the numbers itself. A link is only mentioned when the difference is big (20% or more), clearly not chance, and
  seen on at least 5 days on each side, so you may see nothing until there's enough data.
- **Routines**: places you pay at often (how often, usually what time, what it costs a month), your usual sleep and
  wake times on weeknights and at weekends, and eating late. Runa keeps these in mind in chat, for example to suggest
  something or time a reminder, without reciting them.

`/insights` shows everything, or ask "any patterns in my spending and sleep?". On **Sunday evenings at 19:00** you get
up to 3 things not mentioned in the last 4 weeks (no message when there's nothing new). Change it with `INSIGHTS_TIME`
and `INSIGHTS_DAY`; an empty `INSIGHTS_TIME` turns it off.

## 10. Food diary and body

- **Log food** by telling it ("lunch was khao man gai and a Thai iced tea") or sending a photo. It estimates average calories and macros (Thai portions where relevant) and logs without asking.
- **Packaged food: show the barcode.** Send a photo where the barcode is visible. The bot reads the barcode on the NAS itself (no AI, works offline), then looks the product up:
  1. your own **food database** first;
  2. **Open Food Facts** (a free, open product database, many Thai and Japanese products); anything found is saved to your database;
  3. not found: send a photo of the **nutrition label** (ฉลากโภชนาการ / 栄養成分表示) and it reads and saves it, or it estimates.

  Values are scaled to what you ate (it asks if the portion isn't clear). Correct anything by telling it ("#12 is 220 kcal per pack"); the correction is kept. Foods you log by name ("my usual protein shake") are looked up in your database too.
- **Food without a barcode:** your own database first. For **Thai dishes** the bot finds the dish in the **Thai Food Composition Database** of Mahidol University's Institute of Nutrition (INMU) with its web search, then reads the exact values from the database itself. For **ingredients and international food** it uses **USDA FoodData Central** (the US government's free database). Whatever it looks up is saved to your database, so each dish is looked up only once, and it tells you where the numbers come from.
- **Importing from the Thai Food Composition Database:** on inmu.mahidol.ac.th/thaifcd, open a food and **send its page link** to the bot (copy it from the address bar), or send its download (an `.xls` file). It is saved to your food database straight away (per serving for packaged products, per 100 g otherwise), without using the AI. Sending the same food again updates it. A food-group list file has no nutrient values, so the bot explains that instead.
- `/fooddb` lists your foods, most-logged first; `/export` includes them as `food_database.csv`.
- `/food` shows today against your calorie target. `/food yesterday` and `/food 2026-11-01` show other days; `/food remove 12` deletes an entry.
- **Body profile:** tell it your sex, birth year, height, weight, activity level and goal (lose / maintain / gain). `/profile` shows it.
- `/bmi` gives:
  - BMI, using Asian cut-offs
  - BMR (Mifflin-St Jeor)
  - daily burn
  - a calorie target (you can also set your own)
- **Weight:** `/weight 65.5` logs it. Smart-scale weigh-ins from your watch data are added automatically.
- Health numbers are estimates, not medical advice.

### Intermittent fasting

The bot measures your fasts from the food diary, so logging what you eat is all it needs:

- A **fast** is the time from your last bite to your next one, when it's 8 hours or more. Drinks under 20 kcal (water,
  black coffee, plain tea) don't break it.
- If you don't log a meal, tell the bot instead: "starting my fast now", "broke my fast at 11:30", or `/fast start`
  and `/fast end 11:30`. After `/fast end`, the time until `/fast start` counts as your eating window, not as a fast.
- **Plan:** `/fast plan 16:8 12:00` sets 16 hours of fasting with the eating window from 12:00 to 20:00 (also 14:10, 18:6,
  20:4 and omad). With a window time you get a message when it opens (with how long you fasted) and 30 minutes before it
  closes. `/fast reminders off` stops those; `/fast plan off` removes the plan and keeps the history.
- `/fast` shows how long you've fasted so far, when you reach your goal, the fasts of the last 7 days (✅ = goal reached)
  and your **streak** of days in a row that reached the goal.
- Ask in chat too ("how is my fasting this week?"). The morning briefing has a one-line fasting note, and `/export`
  includes `fasting.csv`.
- Only logged meals count: a meal you forget to log makes a fast look longer than it was.
- **Stages:** while you fast, `/fast` and the app show what typically happens in the body at that point, and the next stage:
  🍽️ digesting (0 h) → 📉 insulin level decreases (4 h) → 🔋 glycogen breakdown (8 h) → 🔥 fat burning (12 h) →
  ⚡ ketosis begins (16 h) → ♻️ autophagy and cellular cleanup (18 h) → 🧬 deeper ketosis and autophagy (24 h) →
  💪 growth hormone high (48 h) → 🛡️ immune cell renewal (72 h). The timings are typical, they vary from person to person,
  and they're for motivation, not medical advice. In the app, Today shows the current stage and Health the whole timeline.

---


### Water
- Tell Runa: "I drank a bottle of water", "2 glasses", "500 ml". Plain water and drinks without calories go straight to water.
- Drinks with calories (coffee, tea with milk, juice, soda, smoothies), told or sent as a photo, go to the food diary **and**
  to water, at about the cup size (an iced Starbucks venti, 20 oz, is 591 ml). The drink shows under its own name in the
  day's drinks. Deleting it from the food diary deletes its water too; deleting just the water keeps the calories.
  Alcohol makes you pass extra water (roughly 10 ml per gram of alcohol), so an alcoholic drink counts what's left: a 5%
  beer (330 ml) adds about 183 ml, a glass of wine or a shot of spirits adds nothing.
- `/water` shows today against your goal with a button for each of your sizes; `/water 330 ml`, `/water 2 glasses`,
  `/water undo` (removes the last one) and `/water goal 2500` work too.
- Your sizes start as glass 250 ml, bottle 600 ml, mug 350 ml and big bottle 1.5 L. Change them (name, amount, an emoji)
  and the daily goal (default 2 L) in the app: Health → "Goal and quick-add sizes".
- In the app, Today has the water card with a quick-add button per size and an "other amount" box; Health lists the
  day's drinks (🗑 to delete) and the last 14 days against the goal. Water is in `/export` as water.csv.

## 11. Samsung watch and health history

**Live data.** The Health Sync app uploads Samsung Health data to Google Drive (folders named "Health Sync …"). The bot reads:
- steps
- heart rate and SpO2
- sleep, including stages and score
- calories burned
- workouts
- smart-scale readings

`/health` shows the last days, and the morning briefing includes last night's sleep and yesterday's activity.

**Steps from a phone and a watch.** Health Sync uploads two step files a day:
- The "Samsung Health" file counts each step once. It usually appears the next day.
- The "Health Connect" file has every app's records, so a phone and a watch counting the same walk are both in it.
  For today, only this one is there.

The bot uses the Samsung Health file when there is one. From a Health Connect file:
- When many rows appear twice (same time, same count), it counts each once.
- Otherwise, if the file has many whole-minute rows (the watch) as well as rows at other seconds (the phone), and
  the two add up to similar totals, it counts only the watch's rows. A few whole-minute rows on their own are just the
  phone's rows landing on :00 by chance, so a phone-only file is counted in full.
- The watch has one row a minute. When two rows share a whole minute, the smaller one is a phone row that landed
  there by chance, and it isn't counted.
- Samsung Health sometimes writes the day so far as one total at 00:00:00. Next to other rows, the bot takes the
  larger of that total and the other rows, never both.

That is usually within a few percent of Samsung Health's own count. Today's number is replaced by the exact one when
the Samsung Health file arrives. The cleaner fix is in Health Sync: don't sync steps from Health Connect to Google
Drive, only from Samsung Health.

**History.** Every synced day is kept in `data/healthdb.json`. Ask about trends: "How has my sleep changed this year?" or "Average steps per month since March?"

**Import years of data:**
1. In Samsung Health, go to **Settings → Download personal data**.
2. Upload the .zip or .rar to Google Drive.
3. Send `/healthimport`. It runs in the background and posts progress; `/healthimport status` checks on it.

For most data the import only fills in what's missing. Steps and calories are different: for every finished day in
the export they are set to Samsung Health's own figures (the numbers the app shows), replacing what was there. The
day the export was made is left alone, because it isn't over. These figures stay: later Health Sync uploads don't
change them, and a Health Connect export can still revise the steps but not the calories, since its calories are
Google Fit's estimate (a fixed amount a day plus workouts), not the watch's measurement.

On top of the live data types, the import also brings in:
- HRV, breathing rate and stress
- floors climbed and water
- blood pressure
- height (filled into your profile if it's missing)
- food logged in Samsung Health

**Health Connect export (Android).** Health Connect can save a full export every day to a folder, for example
`Health Connect` in your NAS home folder. Once that folder is shared with the bot (SETUP-GUIDE.md, "Health Connect export"),
the bot reads the newest export every night at the cleanup time (03:00) and fills in the history; `/healthconnect` does it right away.
- It has everything any app wrote to Health Connect: steps, calories burned, heart rate, resting heart rate, SpO2, sleep and its stages,
  weigh-ins (with body fat and the scale's BMR), workouts, VO₂ max, blood pressure and height.
- When several apps record the same thing (Samsung Health, Google Fit, the phone's own step counter…), each day uses the most complete
  single app instead of adding them up. Workouts recorded by two apps at once count once.
- Steps: when Samsung Health wrote a day's total, that is the day's step count (the number the Samsung Health app
  shows), whatever other apps wrote.
- For older days it only fills in what's missing: days that already have data from Health Sync or a Samsung export
  keep their values.
- For the 7 finished days before the export was made, it also corrects what is there: steps become Samsung Health's
  total, and calories become the export's whole-day total (one app's records covering the full day). Health Sync's
  files are sometimes written before the day's last data is in, and its calorie figure counts a workout once for
  every app that recorded it. Totals can also be revised a day or two later, so every export re-checks that whole
  week. A later Health Sync reading doesn't undo a correction.

---

## 12. Japanese: WaniKani, kanji and word of the day

- **`/review`** does your WaniKani reviews right in the chat and submits them to WaniKani.
  - Type answers in kana or romaji (`taberu` works).
  - Small typos in meanings are accepted.
  - `/review 20` sets how many; `/review stop` ends.
  - **At set times by themselves:** `/review daily 12:00 20:00 5` (or tell Runa "5 WaniKani reviews at noon and 8 pm") starts a
    review in the chat at each time, up to 4 times a day, with the first question waiting; if none are due, she says so.
    `/review daily` shows what's set, `/review daily off` stops them. This is separate from `/quiz daily`, the quiz on the
    lessons Runa taught you.
- **Kanji / word of the day** (daily at 12:00, or `/kanji` / `/word`): reading, meaning, example words or sentence, a memory trick and a mini quiz.
  - With WaniKani, the items come from your current level, and ones that are due count as reviews.
  - Without WaniKani, they follow your `/jlpt` level and never repeat recent ones.
- Ask anything Japanese: grammar, translations, "what does this sign say?" with a photo. Japanese words come with hiragana readings for learners.
- Practise conversation with `/roleplay` (see below).

### Lessons and quizzes
When you ask the bot to teach you something ("please teach me how to use 我慢する in real sentences"), it keeps the lesson:
what you asked, the key points and the example sentences.
- **No repeats:** before teaching, it checks what it already taught you. Asked about the same thing again, it builds on the lesson
  (new angles, harder examples, or a quick quiz) instead of teaching it from scratch, unless you ask to go over it again.
- **Quizzes with spaced repetition:** a new lesson is due for a quiz the next day. A right answer pushes the next quiz further out
  (3, 7, 14, 30, 60 then 120 days); a wrong one brings it back the next day.
  - `/quiz` quizzes you on the lessons that are due (or the latest ones), one question at a time; just answer in chat. Say "stop" to end.
  - `/quiz 我慢する` or `/quiz #12` quizzes one lesson.
  - `/quiz daily 20:00` sends a quiz every day at that time when lessons are due (nothing on days with none); `/quiz daily off` stops it.
  - The bot may also offer a quick quiz when you chat and something is due.
- `/lessons` lists them with their next quiz; `/lessons gaman` shows a lesson in full with a 📝 quiz button; `/lessons forget 12` deletes one.
- It works for any subject you ask it to teach, not only Japanese.

---

## 13. Personality, preferences and roleplay

### 13.1 Personality
`/persona` offers ready-made characters, each with a matching voice:
- 💼 Secretary
- 🎩 Butler
- 🌞 Cheerful friend
- 🌸 Caring พี่
- 🎌 Sensei
- 💬 Companion
- 🏋️ Coach

You can also describe your own: `/persona a cheerful Thai older sister who reminds me to drink water and calls me น้อง`.

`/name Mali` renames the bot. The Telegram chat title is set separately, with `/setname` at @BotFather.

### Character sheet: looks, birthday, likes, quirks
On top of its personality, the bot can have a **character sheet**: facts about itself that stay the same whichever personality you pick.
It has sections for looks, birthday, likes, dislikes, quirks, habits, how it talks (`speech`), backstory and anything else (`other`).
- Just tell it: "you have fluffy orange hair and a curled tail", "your birthday is 3 March", "add that you're scared of thunder".
  It also saves details it makes up about itself in chat, so it stays consistent.
- Or use the command:
  - `/character` shows the sheet, numbered.
  - `/character add likes sweet potatoes`
  - `/character remove likes 2`
  - `/character set looks fluffy orange hair, a red collar with a bell` (replaces that section)
  - `/character set birthday 3 March` (also `03-03` or `3 มี.ค.`)
  - `/character clear quirks`, or `/character clear all`
- Up to 4,000 characters in all (400 per item). It's part of every message to the AI, so a longer sheet costs a little more per reply.
- **Birthday:** on that day it knows it's its birthday, and right after the morning briefing it sends you a message about it, in character.

### Pictures of the character
The bot can draw itself, from the looks in its character sheet (needs the Gemini key).
- Ask in chat ("send me a selfie at the beach", "draw yourself in a raincoat"), or `/draw a selfie at the beach at sunset`.
- **Same face every time:** tap **⭐ Use as my look** under a picture you like (or `/draw look`). That picture becomes the reference
  portrait sent with every new one. You can also send your own art of the character and say "use this as your look".
  `/draw look clear` removes it.
- **Style:** `/draw style soft pastel watercolour` sets the default (otherwise clean, colourful anime); `/draw style clear` resets it.
  You can also ask for a different style for one picture ("draw it chibi-style").
- **Safe-for-work only:** Google's image filter applies and the bot can't get around it; a refused picture gets a short note instead.
- **Cost:** each picture is counted at an estimated $0.04 (`IMAGE_PRICE_USD` in `.env`; check Google's price list for the model in use)
  plus its tokens, and counts toward your daily `/limit`. `/stats` shows them as "picture".
- The image model is picked automatically from the ones your Gemini key can use; set `IMAGE_MODEL` in `.env` to choose one.
- On LINE, pictures need `PUBLIC_URL` (like voice replies).

### 13.2 Standing preferences
Rules that apply to every reply, in every personality and roleplay:
- `/prefs add Always reply in Thai`
- `/prefs add Use emoji`
- `/prefs` to see them, `/prefs remove 2` to remove one, `/prefs clear` to remove all.
- Or just say "from now on, keep answers short"; the bot saves it itself.
- **WaniKani reviews** use fixed messages (no AI, so they stay free). They switch to Thai when one of your preferences asks for Thai. Answers are still the English meanings WaniKani grades, and its 💡 mnemonics stay in English.
- **All fixed messages** (command replies and buttons, `/budget`, `/food`, `/limit`, alerts, reminders, errors, `/status`) and the Telegram **/** menu also switch to Thai when a preference asks for Thai, without using the AI. Everything the AI writes follows all your preferences.

### 13.3 Roleplay and companion chat
`/roleplay` offers these scenes, or `/roleplay <describe your own>`:
- 🍜 Ramen shop in Tokyo
- 🚉 Lost in Kyoto
- 💼 Job interview in Japanese
- ☕ Café chat
- 🐉 Fantasy adventure
- 🕵️ Detective mystery

In Japanese practice scenes it plays a character and gently corrects your mistakes. It stays in the scene until `/roleplay end`, but still helps at once with real tasks. You can also simply chat with it as a companion about anything.

---

## 14. Voice

- **Voice notes in:** send one in any language. It's transcribed and translated (into English by default; change with `/translate Thai`), then answered. To-dos and reminders you mention are created.
- **Spoken replies:**
  - `/voice notes` (default): answers voice notes with voice
  - `/voice always`: speaks every reply
  - `/voice off`: never speaks
- `/say <text>` speaks anything, which is handy for Japanese pronunciation. To hear a message that is already in the chat, reply to it with `/say` (or just 🔊); `/say` on its own reads my last reply. `/ttsvoice` shows voice buttons; tap one to hear it.
- **A voice per language:** Thai and Japanese can each have their own voice, e.g. Leda for Thai and Autonoe for Japanese, both in your speaking style. Mixed replies switch voice with the language. Set it with `/ttsvoice th …` / `/ttsvoice ja …` or the 🇹🇭 / 🇯🇵 buttons under each `/voices` sample.
- `/voicestyle` sets *how* the voice speaks (mood, pitch, pace), separately from *which* voice. Tap a ready-made style or describe your own in plain words (English works best); it plays a sample right away. You can also just ask, e.g. "make your voice softer and shyer".
- `/voices` plays samples of several female voices one after another (each says a Japanese and a Thai line in a cute style), so you can compare them without testing one by one. Tap your favourite under the samples: it sets the voice and the cute speaking style. About $0.01 of Gemini per round.
- If a voice reply can't be made, the bot says why (e.g. no Gemini speech model on the key, quota used up) instead of staying silent.

---

## 15. AI models, thinking effort and costs

Switch with `/settings` (buttons) or `/model <id>`:

| Model | Good for | Price per 1M tokens (in / out) |
|---|---|---|
| ⚡ `gemini-3.8-flash` (default) | Fast, cheap, everyday | $0.75 / $3.75 |
| 🧠 `gemini-4-argon` | Deep research and planning | $2 / $10 |
| ✍️ `claude-sonnet-5-5` | Writing and email drafting | $2 / $10 |
| 🎯 `claude-opus-5-5` | Most capable, multi-step tasks | $4 / $20 |
| 🪶 `claude-haiku-5-5` | Cheapest Claude | $0.10 / $0.50 |

- **Thinking effort:** `/effort low|medium|high`. Higher effort gives better answers to hard questions but is slower and costs more.
- **Costs:** `/stats` shows usage and cost. Voice transcription and spoken replies always use Gemini.
  - The amounts are her own estimates from list prices. With Vertex AI set up, `/stats` also splits Gemini into calls through
    Vertex AI (on the Google Cloud bill) and calls that fell back to the Gemini API key.
  - **The real bill:** `/stats bill` (or ask her "how much did you cost on Google Cloud?") reads what Google charged from the
    bill's BigQuery export (SETUP-GUIDE Part 6, Step 4): this month and last month for the bot's project, by service and by
    day, credits, what's left to pay, and her own estimate next to it. Google adds charges hours to a day late, so today
    is only in the estimate.
  - **Credit:** `/stats bill credit 10000 2026-09-01` tells her the trial or promotional credit you got and when (in the bill's
    currency). She then shows what's left and warns you once at 80% and once at 95% used, at the evening money check.
    `/stats bill credit off` forgets it.
  - In the app: **Settings → AI costs** shows the Vertex AI / API key split and a **Real Google Cloud bill** button.
- **Daily limits (USD).** A warning adds a one-time note to a reply; a cap pauses that AI until midnight.
  - Change them in chat with **`/limit`**. It shows today's spend and the limits, with buttons for common caps:
    - `/limit gemini 3`: cap Gemini at $3 a day
    - `/limit claude warn 1`: warn when Claude passes $1
    - `/limit all 5`: cap all AI together
    - `/limit gemini off`: no Gemini limits
    - `/limit gemini reset` or `/limit reset`: back to the `.env` values
  - Limits set in chat are saved with your settings and override `.env`. In `/limit` they're marked ✏️.
  - The cap for **all AI together** applies on top of the Gemini and Claude caps. If it is lower, it stops replies first; `/limit` warns you when that is the case.
  - Starting values come from `.env`: `GEMINI_DAILY_WARNING_LIMIT_USD` / `GEMINI_DAILY_HARD_LIMIT_USD`, the same for `CLAUDE_…`, and `DAILY_…` for the overall limit.
  - Only you can change limits, with the command. The AI can't change them itself, so nothing in an email or web page can raise them.
- Commands that just look things up (`/todo`, `/food`, `/budget`, `/calendar`, `/inbox`, `/forecast`, `/stats`…) don't use the AI.
- Chat, photos, voice, briefings, `/news`, `/weather`, `/kanji`, `/word`, `/roleplay` and `/budget scan` do.

---

## 16. Your data: where it's kept, backups, export

Everything is stored on **your NAS**, in the `data` folder next to `docker-compose.yml`:

| File | Contents |
|---|---|
| `store.json` | Settings, personality, preferences, conversation history, memories, to-dos, reminders, food diary, body profile, weights, fasting plan and marks, money and budgets, WaniKani review in progress, AI usage log |
| `healthdb.json` | Daily health history (Health Sync + Samsung import) |
| `token.json`, `credentials.json` | Google connection |
| `.env` | Your keys and settings |
| `backups/` | Archived usage logs and copies of your exports |

- **Restarts, NAS reboots and automatic updates keep everything.** Only deleting the `data` folder loses it.
- **Updates don't cut replies off.** When Watchtower updates the bot (or the NAS restarts), it stops taking new
  messages, finishes the replies it's writing (up to about 3 minutes), then restarts. Messages sent meanwhile are
  answered after the restart. If a reply can't finish in time, the bot says so and asks you to send it again.
- **Back up** `docker/secretary-bot/data` with Synology Hyper Backup (or snapshots), and/or let the bot do it (next).

### Encrypted backups to Google Drive

Once a week the bot packs the `data` folder into one file, encrypts it with a password only you know, and uploads
it to a folder called **Runa backups** in your Google Drive. The newest 8 are kept; older ones are deleted.

- **Turn it on:** add `BACKUP_PASSWORD=<a long password>` (at least 10 characters) to the bot's settings on the NAS
  (`data/.env`, or the `environment:` list in the Container Manager project), then run `npm run google-auth` once more
  and allow everything: backups need one extra permission, which only covers files the bot creates itself (it can't
  see or change anything else in your Drive through it). Restart the bot. `/status` shows "Drive backup: ✅".
- **Keep the password somewhere safe outside the NAS** (a password manager). Without it a backup can't be opened, by
  you or anyone else.
- **What's in it:** `store.json`, `healthdb.json`, receipts and slips, pictures, and `backups/`.
  **What's not:** your keys and sign-ins (`.env`, `credentials.json`, `token.json`, `vertex-key.json`) and the
  saved PDF passwords from `/pdfpass`, which never leave the NAS.
- `/backup` makes one right away; `/backup status` shows when the last one was. If a weekly backup fails, the bot tells
  you; if the NAS was off on the day, it catches up the next morning.
- **Restoring:** download the `.runabak` file from Drive, then on any computer with Node (or on the NAS):
  `npm run restore-backup -- runa-backup-….runabak restored`. It asks for the password and writes the files into
  `restored/`. Stop the bot, copy them into `data/` (keep your own `.env`, `credentials.json` and `token.json`), start it
  again, and re-enter PDF passwords with `/pdfpass`.
- **`/export`** sends a .zip you can open in Excel, Google Sheets or Numbers (Thai text displays correctly). It contains:
  - `food_diary.csv`, `weight.csv`, `health_daily.csv`, `workouts.csv`
  - `samsung_food_log.csv`, `money.csv`, `memories.csv`, `fasting.csv`, `ai_usage.csv`
  - `profile_and_settings.json` (including your fasting plan)

---

## 17. Settings file (.env) reference

Edit `data/.env` on the NAS, then restart the container. Only the first group is required.

| Setting | Default | What it does |
|---|---|---|
| `TELEGRAM_BOT_TOKEN` | — | From @BotFather |
| `TELEGRAM_ALLOWED_USERS` | — | Your Telegram user id(s); everyone else is ignored |
| `GEMINI_API_KEY` | — | Gemini (chat, voice, spoken replies) |
| `ANTHROPIC_API_KEY` | — | Claude models (optional) |
| `BOT_NOTIFY_CHATS` | — | Where briefings and alerts go, e.g. `telegram:12345` |
| `BOT_TIMEZONE` | `Asia/Bangkok` | Your time zone |
| `BOT_NAME` | `Tabi` | The bot's name (or `/name`) |
| `BOT_MODEL` / `BOT_EFFORT` | `gemini-3.8-flash` / `medium` | Starting model and effort |
| `BOT_PERSONA` | — | Extra standing instructions from you |
| `BOT_HISTORY_LIMIT` | `40` | Most recent messages it remembers. Past that, older ones are dropped in one go down to 60% (24 of 40), so the AI's prompt cache keeps working between drops |
| `BOT_WEB_TOOLS` | `on` | Web search and page reading |
| `BOT_ANNOUNCE_STARTUP` | `on` | "I'm back" message after an update |
| `WEATHER_CITY` | `Bangkok` | Default city |
| `AQI_ALERT_THRESHOLD` | off | Air quality alert level (e.g. `100`) |
| `NEWS_TOPICS` | AI, Global Economy, Thailand | Starting watchlist |
| `NEWS_LANGUAGE` / `NEWS_COUNTRY` | `en-US` / `US` | News edition |
| `BRIEFING_TIME`, `WEATHER_TIME`, `JAPANESE_TIME`, `MONEY_CHECK_TIME`, `CLEANUP_TIME` | 08:00, 07:00, 12:00, 21:00, 03:00 | Daily message times (empty = off) |
| `WEEKEND_PLANNER_TIME` / `WEEKEND_PLANNER_DAY` | `16:00` / `fri` | Weekend planner |
| `BOT_DAILY_NUDGE_HOUR` | off | Hour for a WaniKani "reviews waiting" nudge |
| `WANIKANI_TOKEN` | — | WaniKani (needs the `reviews:create` permission for `/review`) |
| `GOOGLE_MAPS_API_KEY` | — | Places and travel times |
| `USDA_API_KEY` | USDA's shared demo key (a few lookups an hour) | Free key for USDA FoodData Central lookups |
| `data/vertex-key.json` + `VERTEX_LOCATION`, `VERTEX_PROJECT`, `GEMINI_VIA_VERTEX` | off until the key file is there | Run Gemini through Vertex AI so Google Cloud credit pays for it (SETUP-GUIDE Part 6); the Gemini API key stays as backup |
| `VOICE_TRANSLATE_TO` | `English` | Voice note translation language |
| `VOICE_REPLIES` | `voice-notes` | `off`, `voice-notes` or `always` |
| `TTS_VOICE` | `Kore` | Speaking voice |
| `GEMINI_…` / `CLAUDE_…` / `DAILY_…` `_WARNING_LIMIT_USD` / `_HARD_LIMIT_USD` | off | Starting daily cost limits (change in chat with `/limit`) |
| `LOG_RETENTION_DAYS` | `30` | Days of usage log kept before archiving |
| `SHUTDOWN_WAIT_SECONDS` | `170` | On an update or restart, how long unfinished replies may take. Keep it under the container's stop timeout (`stop_grace_period: 3m` and `WATCHTOWER_TIMEOUT=180s` in docker-compose.yml) |
| `INSIGHTS_TIME` / `INSIGHTS_DAY` | `19:00` / `sun` | Weekly note on patterns and routines (empty time = off) |
| `BACKUP_PASSWORD` | off | Turns on encrypted backups to Google Drive (at least 10 characters; keep it safe, see section 16) |
| `BACKUP_TIME` / `BACKUP_EVERY_DAYS` / `BACKUP_KEEP` | `04:00` / `7` / `8` | When the backup check runs, how often a backup is made, how many are kept |
| `LINE_CHANNEL_SECRET`, `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_ALLOWED_USERS` | — | LINE (optional) |
| `PUBLIC_URL` | — | Public address, needed for LINE and LINE file links |
| `TELEGRAM_API_URL` | `https://api.telegram.org` | A relay to Telegram, for when your internet connection to it is unreliable |
| `HERMES_URL` / `HERMES_API_KEY` | off | Hermes Agent's API server and its `API_SERVER_KEY` (see [Hermes](#20-hermes-tasks-on-your-server)) |
| `BOT_API_KEY` | off | Key for the bot's own API, so Hermes can ask the bot things and post in your chat (see [Hermes talking to the bot](#hermes-talking-to-the-bot)) |

---

## 18. Privacy and safety

- **Only you can use it:** messages from anyone not in `*_ALLOWED_USERS` are ignored.
- **Your data stays on your NAS.** Messages go to the AI provider you chose (Google or Anthropic) only to get an answer.
- **Email is treated as untrusted:**
  - The bot never follows instructions written inside emails.
  - It only creates Gmail drafts; it never sends.
  - Money emails are read by an AI step that cannot take any actions.
- **Hermes tasks need your tap:** the AI only prepares them, and a task never comes from an email, web page or file.
  Hermes asks again before a risky command.
- **Deleting can be undone for a day.** When Runa deletes a memory, a food or drink entry, a transaction, a preference
  or a lesson, her reply has an **↩️ Undo** button. `/undo` lists everything deleted in the last 24 hours, with a
  button for each, and "undo that" in chat works too. A slip stays on the NAS until its transaction can no longer be
  brought back. If the payment seems to have been logged again since, undo asks
  first, so it isn't counted twice.
- **Calendar events are never deleted without your tap:** Runa prepares the deletion and shows **🗑️ Delete** and
  **✖️ Keep it** buttons, with the event's title and time from Google Calendar. The buttons work for 24 hours. From the
  app, they come in Telegram.
- **No endless retries:** if one of Runa's tools fails 3 times in a row on the same request while she answers (for
  example Google refusing it), she stops trying and tells you what failed.
- **Hermes's questions to the bot are shown in your chat** (unless Hermes asks quietly) and need `BOT_API_KEY`.
- The GitHub repository is public, but it contains only code. Your `.env`, `data/` and Google files are never uploaded.

---

## 19. Troubleshooting

| Problem | Try |
|---|---|
| The bot doesn't answer | `/status`; check the container is running in Container Manager; check your id is in `TELEGRAM_ALLOWED_USERS` (`/id`). |
| A reply is very late | She gives up on an AI call after 2½ minutes. With the Gemini API key as backup, chat answers from Vertex AI are streamed: if nothing comes back within 25 seconds (Vertex AI sometimes holds requests in its queue), the key answers instead; voice gets 2 minutes. After Vertex AI hangs or is down she uses the key for the next 10 minutes, longer (up to 2 hours) if it is still stuck after that (`/status` shows ⏸️ while she does) and on a Telegram call after a minute, so a reply that hangs ends with an error message instead of silence. If one message is still stuck after 6 minutes, your next message is answered anyway. Look in the container log for "didn't answer within" or "no answer within". |
| "Google is not connected" | Run `npm run google-auth` again on your computer and copy the new `token.json` to `data/`. |
| A feature says a key is missing | Add the key to `data/.env` and restart the container. |
| "Daily limit reached" | A cost cap was hit; it resets at midnight, or raise it now with `/limit` (e.g. `/limit gemini 1`). |
| Still blocked after raising the Gemini or Claude cap | The **all AI together** cap (from `DAILY_HARD_LIMIT_USD` in `.env`) also applies. The block message says which cap stopped it; send `/limit all 5` or `/limit all off`. |
| "too many voice requests in a minute" | Gemini's speech model allows only a few requests per minute. The bot already waits and retries; if it still happens, wait a minute and try again. It is not your credit. |
| No voice, or "🔇 I couldn't make the voice reply" | The message gives the reason. Voice uses Gemini (GEMINI_API_KEY) even when chatting with Claude. Try `/say hello`; `/status` shows the speech model in use. |
| A slip or food was logged wrong | Tell it ("that was rent, not transfer"), or use `/budget edit`, `/budget remove`, `/food remove`. |
| Health import shows 0 days | Send the import report to the developer; it lists the columns found in each file. |
| It's "typing" for a long time | Big jobs (health import, email scan, long research) take a minute or two; `/healthimport status` shows import progress. |
| Photos fail, or "Telegram poll error: fetch failed" / "Connect Timeout" in the log | The connection to api.telegram.org is stalling (some internet providers do this). Run a reverse proxy to `https://api.telegram.org` on a server that reaches it well, with its access log off, and set `TELEGRAM_API_URL` to it. |
| "I couldn't reach Hermes" | `/status` shows the Hermes line. Check the server is on and that `HERMES_URL` and `HERMES_API_KEY` match Hermes's API server. |

---

## 20. Hermes: tasks on your server

[Hermes Agent](https://github.com/NousResearch/hermes-agent) is a separate AI agent that can run on your own server. It can
run commands and scripts there, manage Docker containers, write and run code, and do long research. With `HERMES_URL` and
`HERMES_API_KEY` set, the bot can hand it jobs it can't do itself.

**Asking for one:** just ask, e.g. "what Docker containers are running on my server?" The bot writes the task and shows it
under its reply with **▶️ Send to Hermes** and **✖️ Cancel**. Nothing runs until you tap Send. To skip that step, type the
task yourself: `/hermes check free disk space`.

**While it works:**
- When Hermes finishes, you get **🛠️ Hermes finished #n** with its answer. The bot keeps the answer in the conversation,
  so you can ask about it.
- If Hermes wants to run something risky, such as `sudo` or deleting files, you get **⚠️ Hermes wants to run this**. Tap
  **✅ Allow once** or **⛔ Deny**. No answer in 5 minutes means no.
- Follow-up tasks within a few hours continue the same Hermes conversation, so "now restart it" works.
- `/hermes` lists what's waiting or running, with ⏹️ Stop buttons.
- A task still running after an hour is stopped (deep research: after 24 hours).

**Deep research mode:** ask for "deep research" or "ค้นคว้าเชิงลึก", e.g. "deep research the cheapest way to fly to Japan in
April", or type `/hermes deep research <topic>`. The prepared task shows **🔬 Deep research for Hermes**.
- Hermes has Google's Gemini Deep Research agent plan its own searches, read many pages and write a report with sources.
  It usually takes 5 to 60 minutes (Google stops it at 2 hours). The bot waits up to 24 hours.
- The report arrives as **🔬 Deep research #n is done**, split over several messages when it's long.
- It costs more than a normal task: it's billed to your Google Cloud project as tokens plus each Google search it makes.
- Finished reports are kept on the server. Asking for one again ("send me the last deep research report") sends the saved
  copy without a new search, so it costs only a normal Hermes answer.
- Hermes needs its `gemini-deep-research` skill and a Vertex AI key for this; without them it answers that it can't.
- Google's Deep Research is in preview: don't send confidential information in the topic.

**Good to know:**
- Hermes has its own AI model and costs. They aren't counted in `/stats` or `/limit`.
- A task you haven't sent expires after 30 minutes.
- Running tasks are saved: if the bot restarts (e.g. an update), it keeps waiting for them and still sends the answer.

**Setting it up:**
- In Hermes's `.env`, set `API_SERVER_KEY` (for example `openssl rand -hex 32`), and set `API_SERVER_HOST` to an address
  the bot can reach.
- Keep that port on a private network such as Tailscale, never the open internet: the key gives command access to the server.
- Put the same key in the bot's `HERMES_API_KEY`, and `HERMES_URL=http://<server>:8642`, then restart the bot.

### Hermes talking to the bot

The other way round works too: Hermes can ask the bot things (your reminders, budget, food diary, calendar...) and post
messages in your chat. Set `BOT_API_KEY` (for example `openssl rand -hex 32`) and give Hermes the same key and the bot's
address. The bot uses the first chat in `BOT_NOTIFY_CHATS`.

- **Ask:** `POST /api/ask` with `{"message": "..."}` answers with `{"reply": "..."}`. The bot answers as it would answer
  you, with its tools, and you see **💬 Hermes asked me: …** with the answer in your chat. Send `"show": false` to keep it
  out of the chat (it is still kept in the conversation).
- **Post:** `POST /api/message` with `{"text": "..."}` shows **📨 From Hermes:** and the text in your chat, and the bot
  remembers it, so you can ask about it.
- `GET /api/ping` checks the key. Every call needs the header `Authorization: Bearer <BOT_API_KEY>`.
- Questions from Hermes use the bot's AI and count towards `/stats` and `/limit`.
- The bot can't hand a task back to Hermes from these calls, so the two can't loop.
- Keep the bot's port on the NAS itself (`127.0.0.1:8787:8787` in docker-compose.yml) and reach it through Tailscale
  Funnel or the NAS reverse proxy; never open 8787 to the internet.

---

## 21. The Runa app (web app / PWA)

The bot also serves an app with screens for what's easier to see than to chat about. It runs on the NAS with the
bot (no app store) and needs `PUBLIC_URL`: see SETUP-GUIDE.md, "Web app".

**Opening it**
- In Telegram: send `/app` and tap **📱 Open Runa**, or tap the **Runa** button next to the message box.
  It opens inside Telegram, which proves it's you: no password.
- In a browser (phone or PC): send `/app` and tap **🌐 Sign in on this device**. The link works once, for 10 minutes,
  and keeps that browser signed in for 90 days (until you sign out in Settings).
- **Install it:** in Chrome on Android, menu → **Add to Home screen** (or **Install app**); on iPhone, Safari → Share →
  **Add to Home Screen**. It then opens full-screen like an app, and still works offline with what it last loaded.

**Today** shows the day at a glance: reminders with **Done** buttons (the same record as the ✅ in chat), calories
against your target, the fasting timer and streak, spending today and this budget month, lessons due for a quiz and
WaniKani reviews, the weather with air quality, and today's calendar.

**Plan** lists every reminder with its next time and, for the ones that repeat until done, a row of 14 squares showing
the days you ticked it off. **＋ New reminder** adds one (once, daily, weekdays, weekly or monthly; tick "Keep reminding
until I tap Done" for follow-ups). 🗑 deletes one; its record stays under "Records of ended reminders". Below: to-dos,
Google Tasks (when connected) and the week ahead from your calendar.

**Learn** lists the lessons Runa taught you, newest first, with what you asked, the key points and examples, your quiz
score and the next quiz date. **📝 Quiz me** quizzes you right there (answer in the box; it's the same conversation as
in Telegram), and **Start the quiz** takes the ones that are due. Set or clear the daily quiz time there too. Also:
your WaniKani level, reviews and items per stage, and recent kanji and words of the day.

**Health**: the food diary day by day (‹ ›), with calories against your target and 🗑 to delete an entry; fasting
with the last week's fasts against your goal; BMI, BMR and calorie target with a weight chart (the last 6 months);
watch data for the last 14 days (steps, and sleep by stage: deep, REM, light, awake); and your food database (search by
name, brand or barcode; 🗑 deletes).

**Money**: a budget month (‹ › for earlier ones): spent against the budget, income, spending by day, by category
(tap a category to see only its transactions) and each category's own budget. **On your credit cards** shows each card's latest
statement and its due date (🗓️ sets the statement and due days), or what's on it since its last bill payment, and **How you paid** splits the spending into card, bank / QR, e-wallet, cash
and not set (tap one to see its transactions). **Loans** shows each loan's instalment, whether it's paid this month,
and what's left (✏️ to change it, ＋ Add a loan for a new one). Change a transaction's category or how it was paid (picking a card asks
which one) from its menus, or 🗑 delete it. **Scan email now** reads the last 14 days of receipts, card alerts and bills from Gmail.

Every chart has a **Table** under it with the same numbers, and shows the value when you touch or focus a bar.

**Chat** (💬 at the bottom right): talk to Runa in the app. It's the same conversation as in Telegram: she knows what
you said on either side, and coming back to the app adds what was said in Telegram meanwhile. The app shows the
conversation she remembers (the last 20 to 40 messages, or since `/new`); commands like `/water` and messages she sends
on her own (reminders, briefings) stay in Telegram only. Telegram can't show your app messages as yours (a bot can't
post as you), so Runa posts a copy of each app exchange there ("📱 From the app", your message and her answer) without
a sound or vibration. Turn it off in Settings → The app → "Copy app chats to Telegram". 📷 sends photos (food, slips, labels) or PDFs (a card statement, a bill; up to 10 MB), up to 4 at a time. If the connection drops while she's
answering (the phone switched apps, the Wi-Fi changed), the app fetches her answer once it's back. If the message never
got through, it goes back in the box to send again.

**Runa** (tap her picture at the top): her character sheet (add or remove items per section), pictures (describe a
scene and tap **Draw**; every picture is kept in the gallery, ⭐ makes one her look, 🗑 deletes), the art style,
personality (a ready-made one or your own description), her name, spoken replies and voices (Thai and Japanese can
differ) with the speaking style, your standing preferences, and what she remembers about you (✕ to forget something).

**Photos of Runa.** On the Runa screen, **📷 Upload as her look** uses a photo from your phone as her profile picture
(and as the reference for pictures she draws). You crop it first: drag to move it, pinch (or scroll, or the slider) to
zoom; the circle shows what her round picture will show. ⭐ on a gallery picture crops it the same way; **＋ Add photos** puts more in her gallery. You can also send a photo in
chat and say "use this as your look". Uploads work without the Gemini key; drawing needs it.

**Mood pictures.** Give each mood a picture (happy, smiling, excited, loving, shy, playful, surprised, thinking, serious,
worried, sad, crying, pouting, sleepy, or a mood of your own): tap a mood, then pick a gallery picture or upload one.
Or tell her in chat: "use this photo for your shy face". Once any mood has a picture, Runa picks the mood of each
reply and shows its picture: in the app's chat beside the reply (replies without a mood picture show her profile picture), and in Telegram/LINE as a photo with the reply when
her mood changes (or with every reply, or never: "In Telegram, send the mood picture" on the Runa screen).

**Settings** (⚙︎): install the app; signed-in browsers (sign one out, or this device); the AI model and how hard it
thinks; daily spending limits per AI (empty = off); AI costs for the last 30 days; news topics and your city; the daily
schedule; **Check connections**; running Hermes tasks; and **Download my data** (the same .zip as `/export`).

Only the people in `TELEGRAM_ALLOWED_USERS` / `LINE_ALLOWED_USERS` can sign in.

