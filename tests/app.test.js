const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const root = process.cwd();
const files = ["index.html", "styles.css", "app.js", "manifest.webmanifest", "sw.js"];

for (const file of files) {
  assert.ok(fs.existsSync(`${root}/${file}`), `${file} mevcut olmalı`);
}

const html = fs.readFileSync(`${root}/index.html`, "utf8");
const js = fs.readFileSync(`${root}/app.js`, "utf8");
const css = fs.readFileSync(`${root}/styles.css`, "utf8");

assert.ok(fs.existsSync(`${root}/public/app.js`), "Vercel uygulama paketi derlenmiş olmalı");
assert.match(fs.readFileSync(`${root}/public/app.js`, "utf8"), /api\/videos\/upload-token/);
assert.match(html, /Giriş Yap/);
assert.match(html, /Kayıt Ol/);
assert.match(html, /Jeton Satın Al/);
assert.match(html, /Canlı Yayınları İzle/);
assert.match(js, /data-friend-follow/);
assert.match(js, /sendGift/);
assert.match(js, /renderSearch/);
assert.match(js, /publishVideoBlob/);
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
const testData = fs.mkdtempSync(path.join(os.tmpdir(), "b-media-test-"));
const server = spawn(process.execPath, ["server.js"], {
  cwd: root,
  env: { ...process.env, PORT: String(port), BMEDIA_DATA_DIR:testData },
  stdio: ["ignore", "pipe", "pipe"]
});
let vercelServer;

const timer = setTimeout(() => {
  server.kill();
  throw new Error("Sunucu zaman aşımına uğradı");
}, 5000);

async function request(url, { method = "GET", body, cookie, contentType } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = http.request(target, {
      method,
      headers:{
        ...(cookie ? { Cookie:cookie } : {}),
        ...(contentType ? { "Content-Type":contentType } : {})
      }
    }, response => {
      let responseBody = "";
      response.setEncoding("utf8");
      response.on("data", chunk => responseBody += chunk);
      response.on("end", () => resolve({
        status:response.statusCode,
        body:responseBody,
        data: (() => { try { return JSON.parse(responseBody); } catch (_) { return {}; } })(),
        cookie:response.headers["set-cookie"]?.[0]?.split(";")[0],
        setCookie:response.headers["set-cookie"]?.[0]
      }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function run() {
  try {
    await new Promise(resolve => setTimeout(resolve, 300));
    const base = `http://127.0.0.1:${port}`;
    const index = await request(`${base}/`);
    const styles = await request(`${base}/styles.css`);
    const script = await request(`${base}/app.js`);
    const manifest = await request(`${base}/manifest.webmanifest`);
    assert.equal(index.status, 200);
    assert.equal(styles.status, 200);
    assert.equal(script.status, 200);
    assert.equal(manifest.status, 200);
    assert.match(index.body, /id="authScreen"/);
    assert.equal((await request(`${base}/api/me`)).status, 401);

    const creator = await request(`${base}/api/auth/register`, {
      method:"POST",
      contentType:"application/json",
      body:JSON.stringify({
        email:"creator@example.test",
        name:"Video Creator",
        password:"creator-pass-123",
        role:"producer",
        admin:true
      })
    });
    assert.equal(creator.status, 201);
    assert.equal(creator.data.user.role, "user");
    const creatorCookie = creator.cookie;
    const producer = await request(`${base}/api/auth/register`, {
      method:"POST",
      contentType:"application/json",
      body:JSON.stringify({ email:"alimertbasegmez@gmail.com", name:"Producer", password:"producer-pass-123" })
    });
    assert.equal(producer.data.user.role, "producer");
    const producerCookie = producer.cookie;

    const upload = await request(`${base}/api/videos?caption=Paylasilan+video`, {
      method:"POST",
      cookie:creatorCookie,
      contentType:"video/mp4",
      body:Buffer.from("test video bytes")
    });
    assert.equal(upload.status, 201);
    const videoId = upload.data.video.id;

    const unauthorizedProducerAccess = await request(`${base}/api/producer/videos`, { cookie:creatorCookie });
    assert.equal(unauthorizedProducerAccess.status, 403);
    const producerUpdate = await request(`${base}/api/producer/videos/${videoId}`, {
      method:"PATCH",
      cookie:producerCookie,
      contentType:"application/json",
      body:JSON.stringify({ views:42, goalDays:3, goalViews:500 })
    });
    assert.equal(producerUpdate.status, 200);
    assert.equal(producerUpdate.data.video.views, 42);

    const like = await request(`${base}/api/videos/${videoId}/like`, { method:"POST", cookie:producerCookie, contentType:"application/json", body:"{}" });
    const comment = await request(`${base}/api/videos/${videoId}/comments`, { method:"POST", cookie:producerCookie, contentType:"application/json", body:JSON.stringify({ text:"Güzel video!" }) });
    const follow = await request(`${base}/api/users/${creator.data.user.id}/follow`, { method:"POST", cookie:producerCookie, contentType:"application/json", body:"{}" });
    assert.equal(like.data.liked, true);
    assert.equal(comment.status, 201);
    assert.equal(follow.data.following, true);

    const producerFeed = await request(`${base}/api/me`, { cookie:producerCookie });
    assert.equal(producerFeed.data.videos[0].likes, 1);
    assert.equal(producerFeed.data.videos[0].comments, 1);
    assert.equal(producerFeed.data.videos[0].views, 42);
    const media = await request(`${base}${upload.data.video.url}`);
    assert.equal(media.status, 200);
    const logout = await request(`${base}/api/auth/logout`, { method:"POST", cookie:creatorCookie, contentType:"application/json", body:"{}" });
    assert.equal(logout.status, 200);
    assert.match(logout.setCookie, /Max-Age=0/);

    vercelServer = spawn(process.execPath, ["server.js"], {
      cwd:root,
      env:{
        ...process.env,
        PORT:String(port + 1),
        VERCEL:"1",
        DATABASE_URL:"",
        BMEDIA_SESSION_SECRET:"test-session-secret-long-enough-32",
        BMEDIA_DATA_DIR:testData
      },
      stdio:["ignore", "pipe", "pipe"]
    });
    await new Promise(resolve => setTimeout(resolve, 300));
    const vercelApi = await request(`http://127.0.0.1:${port + 1}/api/me`);
    assert.equal(vercelApi.status, 503);
    assert.match(vercelApi.data.message, /DATABASE_URL/);
    const vercelHealth = await request(`http://127.0.0.1:${port + 1}/api/health`);
    assert.equal(vercelHealth.status, 200);
    assert.equal(vercelHealth.data.databaseConfigured, false);
    console.log("✅ Ortak sunucu: kayıt, paylaşım, etkileşim ve yapımcı yetkisi geçti");
  } finally {
    clearTimeout(timer);
    server.kill();
    vercelServer?.kill();
    if (server.exitCode === null) await new Promise(resolve => server.once("exit", resolve));
    if (vercelServer?.exitCode === null) await new Promise(resolve => vercelServer.once("exit", resolve));
    fs.rmSync(testData, { recursive:true, force:true });
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
