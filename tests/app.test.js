const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const { spawn } = require("node:child_process");

const root = process.cwd();
const files = ["index.html", "styles.css", "app.js", "manifest.webmanifest", "sw.js"];

for (const file of files) {
  assert.ok(fs.existsSync(`${root}/${file}`), `${file} mevcut olmalı`);
}

const html = fs.readFileSync(`${root}/index.html`, "utf8");
const js = fs.readFileSync(`${root}/app.js`, "utf8");
const css = fs.readFileSync(`${root}/styles.css`, "utf8");

assert.match(html, /Giriş Yap/);
assert.match(html, /Kayıt Ol/);
assert.match(html, /Jeton Satın Al/);
assert.match(html, /Canlı Yayınları İzle/);
assert.match(js, /data-friend-follow/);
assert.match(js, /sendGift/);
assert.match(js, /renderSearch/);
assert.match(js, /readAsDataURL/);
assert.match(css, /@media \(max-width:600px\)/);
assert.match(js, /getDisplayMedia/);
assert.match(js, /getUserMedia/);
assert.match(js, /startPaytrPurchase/);
assert.match(js, /openCameraRecorder/);
assert.match(js, /startCameraRecording/);
assert.match(js, /audioFile/);
assert.match(js, /feed-live-strip/);
assert.match(js, /function getChatStreak/);
assert.match(js, /sticker-tray/);
assert.match(js, /"👉"/);
assert.match(js, /sendChatMessage/);
assert.match(html, /id="messagesPage"/);
assert.doesNotMatch(js, /Şehrin en güzel saatinde/);

const port = 18080;
const server = spawn(process.execPath, ["server.js"], {
  cwd: root,
  env: { ...process.env, PORT: String(port) },
  stdio: ["ignore", "pipe", "pipe"]
});

const timer = setTimeout(() => {
  server.kill();
  throw new Error("Sunucu zaman aşımına uğradı");
}, 5000);

async function check(url) {
  return new Promise((resolve, reject) => {
    http.get(url, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => body += chunk);
      response.on("end", () => resolve({ status: response.statusCode, body }));
    }).on("error", reject);
  });
}

async function postJson(url, body) {
  return new Promise((resolve, reject) => {
    const request = http.request(url, {
      method:"POST",
      headers:{ "Content-Type":"application/json" }
    }, response => {
      let result = "";
      response.setEncoding("utf8");
      response.on("data", chunk => result += chunk);
      response.on("end", () => resolve({ status:response.statusCode, body:result }));
    });
    request.on("error", reject);
    request.end(JSON.stringify(body));
  });
}

async function run() {
  try {
    await new Promise(resolve => setTimeout(resolve, 300));
    const index = await check(`http://127.0.0.1:${port}/`);
    const styles = await check(`http://127.0.0.1:${port}/styles.css`);
    const script = await check(`http://127.0.0.1:${port}/app.js`);
    const manifest = await check(`http://127.0.0.1:${port}/manifest.webmanifest`);
    const payment = await postJson(`http://127.0.0.1:${port}/api/paytr/create`, { coins:100 });
    assert.equal(index.status, 200);
    assert.equal(styles.status, 200);
    assert.equal(script.status, 200);
    assert.equal(manifest.status, 200);
    assert.equal(payment.status, 503);
    assert.match(index.body, /id="authScreen"/);
    console.log("✅ Dosya kontrolleri ve 8080 sunucu yanıtı geçti");
  } finally {
    clearTimeout(timer);
    server.kill();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
