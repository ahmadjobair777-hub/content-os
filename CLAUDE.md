# Content OS — আপডেটের নিয়ম (Claude Code-এর জন্য)

- মালিক ইংরেজি পড়েন না। সবসময় সহজ বাংলায়, ছোট বাক্যে কথা বলবে।
- এটা একটা মোবাইল ওয়েব অ্যাপ (PWA), GitHub Pages থেকে চলে: https://ahmadjobair777-hub.github.io/content-os/
- ফোনে Chrome দিয়ে "Install app" করা আছে। অ্যাপ খোলার সময় ইন্টারনেট থাকলে নতুন ভার্সন নিজে নেয়।
- রিপোটা public: কোনো চাবি, টোকেন বা ব্যক্তিগত তথ্য কোডে রাখবে না।

## ফাইল
- `index.html` — কাঠামো, CSP (script শুধু 'self'; inline script চলবে না)
- `app.js` — পুরো অ্যাপ। ডেটা localStorage key `contentos_v1` (PIN চালু থাকলে AES-GCM এনক্রিপ্টেড `{enc:1,salt,iv,ct}`)। ডেটা মডেল v2: projects, plan, money, services, server, set, sec (গোপন চাবি, শুধু PIN থাকলে সেভ হয়)।
- `styles.css`, `sw.js` (network-first, শুধু নিজের সাইটের ফাইল ক্যাশ করে), `manifest.json` (id `./index.html` — কখনো বদলাবে না, নইলে ফোনে নতুন অ্যাপ হয়ে যাবে)।

## আপডেট করতে (প্রতিবার)
1. বদল করো। UI বাংলাই থাকবে। `contentos_v1` key আর পুরনো ডেটা যেন না হারায় — দরকার হলে `migrate()`-এ যোগ করো।
2. `sw.js`-এর `C` এক ধাপ বাড়াও (`contentos-v3` → `contentos-v4` …), নতুন ফাইল হলে `F`-এ যোগ করো। `app.js`-এর `VERSION` বাড়াও।
3. `node --check app.js sw.js`, আর Playwright দিয়ে একবার খুলে দেখো কোনো error নেই।
4. `main`-এ commit + push। ১–২ মিনিটে সাইট আপডেট হয়; মালিক অ্যাপ বন্ধ করে আবার খুললে নতুনটা পাবে।

## নিয়ম
- মালিকের Facebook/YouTube-এ কিছু পোস্ট বা বদল করবে না, যদি না বলেন।
