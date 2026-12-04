# Content OS — আপডেটের নিয়ম (Claude Code-এর জন্য)

- মালিক ইংরেজি পড়েন না। সবসময় সহজ বাংলায়, ছোট বাক্যে কথা বলবে।
- এটা একটা মোবাইল ওয়েব অ্যাপ (PWA), GitHub Pages থেকে চলে: https://ahmadjobair777-hub.github.io/content-os/
- ফোনে Chrome দিয়ে "Install app" করা আছে। অ্যাপ খোলার সময় ইন্টারনেট থাকলে নতুন ভার্সন নিজে নেয়।
- রিপোটা public: কোনো চাবি, টোকেন বা ব্যক্তিগত তথ্য কোডে রাখবে না।

## ফাইল
- `index.html` — কাঠামো, CSP (script শুধু 'self'; inline script চলবে না)
- `app.js` — পুরো অ্যাপ। ডেটা localStorage key `contentos_v1` (PIN চালু থাকলে AES-GCM এনক্রিপ্টেড `{enc:1,salt,iv,ct}`)। ডেটা মডেল v2: projects, plan, money, services, server, set, ai (AI সহকারী: প্রোভাইডার, মডেল, উত্তরের ইতিহাস), sec (গোপন চাবি yt/gh/hook/fb/ai — শুধু PIN থাকলে সেভ হয়)।
- AI: ব্রাউজার থেকে সরাসরি Gemini (ফ্রি, Google Search সহ), OpenRouter (ফ্রি মডেল, DeepSeek), Groq, DeepSeek, OpenAI, Anthropic বা যেকোনো OpenAI-মতো API। চাবি ছাড়া: প্রশ্ন কপি করে ChatGPT/DeepSeek/Gemini/Claude ওয়েব খোলে। AI-এর লেখা সবসময় `esc()` করে দেখাবে — কখনো raw HTML নয়।
- `privacy.html` — Play Store-এর জন্য গোপনীয়তা নীতি।
- `styles.css`, `sw.js` (network-first, শুধু নিজের সাইটের ফাইল ক্যাশ করে), `manifest.json` (id `./index.html` — কখনো বদলাবে না, নইলে ফোনে নতুন অ্যাপ হয়ে যাবে)।

## আপডেট করতে (প্রতিবার)
1. বদল করো। UI বাংলাই থাকবে। `contentos_v1` key আর পুরনো ডেটা যেন না হারায় — দরকার হলে `migrate()`-এ যোগ করো।
2. `sw.js`-এর `C` এক ধাপ বাড়াও (এখন `contentos-v6` → পরের বার `contentos-v7` …), নতুন ফাইল হলে `F`-এ যোগ করো। `app.js`-এর `VERSION` আর `BUILD` বাড়াও, `version.json`-এর build/version একই করো — এতে সবার ফোনে "নতুন আপডেট এসেছে" দেখায়।
3. `node --check app.js sw.js`, আর Playwright দিয়ে একবার খুলে দেখো কোনো error নেই।
4. `main`-এ commit + push। ১–২ মিনিটে সাইট আপডেট হয়; মালিক অ্যাপ বন্ধ করে আবার খুললে নতুনটা পাবে।

## নিয়ম
- মালিকের Facebook/YouTube-এ কিছু পোস্ট বা বদল করবে না, যদি না বলেন।

## বিক্রির জন্য (প্রোডাক্ট)
- অ্যাপটা সবার জন্য: কোনো মালিক-নির্দিষ্ট তথ্য কোডে রাখবে না। প্রথমবার খুললে onboarding (PIN → প্রথম চ্যানেল)। প্রত্যেকের ডেটা তার নিজের ফোনে।
- লাইসেন্স: `LIC_PUB` (ECDSA P-256 public key) দিয়ে `COS1.<payload>.<sig>` যাচাই। ফ্রি = `FREE_CH` চ্যানেল। Private key এখানে কখনো নয় — সেটা মালিকের private রিপো untold-atlas-এর `tools/content-os-license/`-এ।
- ডেভেলপার মোড: "আরো → অ্যাপ সম্পর্কে"-এ ভার্সন বাটন ৭ বার চাপলে (মালিকের জন্য "Claude দিয়ে অ্যাপে যোগ করাও")।
- প্রতিটা আপডেটে `CHANGES`-এর শুরুতে নতুন ভার্সনের বাংলা তালিকা যোগ করবে — ব্যবহারকারীরা "নতুন কী এলো" দেখে।
- `privacy.html`, `terms.html`, `LICENSE` (সব অধিকার সংরক্ষিত) — আইনি পাতা।

## v6 থেকে
- ভাষা: UI বাংলায় লেখা; `i18n-en.js`-এ ইংরেজি অনুবাদ (key = বাংলা লেখা, সংখ্যা `{#}`)। নতুন বাংলা লেখা যোগ করলে এখানে ইংরেজিও যোগ করো। অন্য ভাষা AI দিয়ে অনুবাদ হয়ে ফোনে ক্যাশ হয়।
- দাম: `plans.json` (currency, প্ল্যান, monthly/yearly দাম; `null` = "দাম শিগগির")। শুধু এটা বদলালেই সবার অ্যাপে দাম বদলায়।
- রং/মোড/ভাষা: localStorage `contentos_ui`।
- APK: `.github/workflows/apk.yml` (TWA, bubblewrap) — GitHub Release-এ APK।
