const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const https = require("node:https");
const { AsyncLocalStorage } = require("node:async_hooks");

const root = __dirname;
try {
  const envFile = fs.readFileSync(path.join(root, ".env"), "utf8");
  for (const line of envFile.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)\=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
} catch (_) {}
const port = Number(process.env.PORT) || 8080;
const dataDirectory = path.resolve(process.env.BMEDIA_DATA_DIR || path.join(root, "data"));
const uploadsDirectory = path.join(dataDirectory, "uploads");
const databaseFile = path.join(dataDirectory, "database.json");
const producerEmail = "alimertbasegmez@gmail.com";
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg"
};

const requestState = new AsyncLocalStorage();
let neonPool;
const localSessionSecret = crypto.randomBytes(32).toString("hex");
if (!process.env.VERCEL) fs.mkdirSync(uploadsDirectory, { recursive:true });

function emptyDatabase() {
  return { users:[], videos:[], follows:[], comments:[], saved:[], payments:[] };
}

function readDatabase() {
  if (!fs.existsSync(databaseFile)) {
    return emptyDatabase();
  }
  const parsed = JSON.parse(fs.readFileSync(databaseFile, "utf8"));
  return {
    users:Array.isArray(parsed.users) ? parsed.users : [],
    videos:Array.isArray(parsed.videos) ? parsed.videos : [],
    follows:Array.isArray(parsed.follows) ? parsed.follows : [],
    comments:Array.isArray(parsed.comments) ? parsed.comments : [],
    saved:Array.isArray(parsed.saved) ? parsed.saved : [],
    payments:Array.isArray(parsed.payments) ? parsed.payments : []
  };
}

const localDatabase = readDatabase();
const database = new Proxy({}, {
  get(_target, property) {
    if (property === "toJSON") {
      return () => requestState.getStore()?.database || localDatabase;
    }
    return (requestState.getStore()?.database || localDatabase)[property];
  },
  set(_target, property, value) {
    (requestState.getStore()?.database || localDatabase)[property] = value;
    return true;
  }
});

function persistDatabase() {
  const context = requestState.getStore();
  if (context?.client) {
    context.dirty = true;
    return;
  }
  const tempFile = `${databaseFile}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(database), { mode:0o600 });
  fs.renameSync(tempFile, databaseFile);
}

function getNeonPool() {
  if (!process.env.DATABASE_URL) {
    throw new Error("DATABASE_URL ortam değişkeni tanımlı değil.");
  }
  if (!neonPool) {
    const { neonConfig, Pool } = require("@neondatabase/serverless");
    neonConfig.webSocketConstructor = require("ws");
    neonPool = new Pool({ connectionString:process.env.DATABASE_URL, max:1 });
  }
  return neonPool;
}

async function withNeonDatabase(handler) {
  const pool = getNeonPool();
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS bmedia_app_state (
        id SMALLINT PRIMARY KEY CHECK (id = 1),
        document JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO bmedia_app_state (id, document) VALUES (1, $1::jsonb) ON CONFLICT (id) DO NOTHING",
      [JSON.stringify(emptyDatabase())]
    );
    const result = await client.query("SELECT document FROM bmedia_app_state WHERE id = 1 FOR UPDATE");
    const context = {
      database:typeof result.rows[0].document === "string"
        ? JSON.parse(result.rows[0].document)
        : result.rows[0].document,
      client,
      dirty:false
    };
    await requestState.run(context, handler);
    if (context.dirty) {
      await client.query(
        "UPDATE bmedia_app_state SET document = $1::jsonb, updated_at = NOW() WHERE id = 1",
        [JSON.stringify(context.database)]
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function publicUser(user, includeEmail = false) {
  return {
    id:user.id,
    name:user.name,
    handle:user.handle,
    ...(includeEmail ? { email:user.email } : {}),
    role:user.email.toLowerCase() === producerEmail ? "producer" : "user",
    real:true
  };
}

function cookieMap(request) {
  return Object.fromEntries((request.headers.cookie || "").split(";").map(item => {
    const [key, ...value] = item.trim().split("=");
    return [key, value.join("=")];
  }).filter(([key]) => key));
}

function sessionSecret() {
  if (process.env.VERCEL && !process.env.BMEDIA_SESSION_SECRET) {
    throw new Error("BMEDIA_SESSION_SECRET ortam değişkeni tanımlı değil.");
  }
  return process.env.BMEDIA_SESSION_SECRET || localSessionSecret;
}

function sessionToken(userId, expiresAt) {
  const payload = `${userId}.${expiresAt}`;
  const signature = crypto.createHmac("sha256", sessionSecret()).update(payload).digest("base64url");
  return `${payload}.${signature}`;
}

function authenticatedUser(request) {
  const token = cookieMap(request).bmedia_session;
  if (!token) return null;
  const [userId, expiration, signature] = token.split(".");
  const expiresAt = Number(expiration);
  if (!userId || !Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(Date.now() / 1000) || !signature) return null;
  const expected = sessionToken(userId, expiresAt);
  const expectedSignature = expected.slice(expected.lastIndexOf(".") + 1);
  const actualBytes = Buffer.from(signature);
  const expectedBytes = Buffer.from(expectedSignature);
  if (actualBytes.length !== expectedBytes.length || !crypto.timingSafeEqual(actualBytes, expectedBytes)) return null;
  return database.users.find(user => user.id === userId) || null;
}

function setSession(response, request, userId) {
  const maxAge = 604800;
  const token = sessionToken(userId, Math.floor(Date.now() / 1000) + maxAge);
  const secure = request.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
  response.setHeader("Set-Cookie", `bmedia_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`);
}

function videoForViewer(video, viewer) {
  const author = database.users.find(user => user.id === video.userId);
  return {
    ...video,
    author:author ? publicUser(author) : null,
    likes:video.likes.length,
    comments:database.comments.filter(comment => comment.videoId === video.id).length,
    liked:video.likes.includes(viewer.id),
    saved:database.saved.some(item => item.userId === viewer.id && item.videoId === video.id),
    following:database.follows.some(item => item.followerId === viewer.id && item.followedId === video.userId)
  };
}

function parseCookies(request) {
  return cookieMap(request);
}

function readJson(request) {
  if (request.body !== undefined) {
    if (Buffer.isBuffer(request.body)) return Promise.resolve(JSON.parse(request.body.toString("utf8") || "{}"));
    if (typeof request.body === "string") return Promise.resolve(JSON.parse(request.body || "{}"));
    return Promise.resolve(request.body || {});
  }
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", chunk => {
      body += chunk;
      if (body.length > 10000) {
        reject(new Error("Request too large"));
        request.destroy();
      }
    });
    request.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); }
      catch (_) { reject(new Error("Invalid JSON")); }
    });
  });
}

function readText(request) {
  if (Buffer.isBuffer(request.body)) return Promise.resolve(request.body.toString("utf8"));
  if (typeof request.body === "string") return Promise.resolve(request.body);
  if (request.body && typeof request.body === "object") {
    return Promise.resolve(new URLSearchParams(request.body).toString());
  }
  return new Promise((resolve, reject) => {
    let body = "";
    request.on("data", chunk => body += chunk);
    request.on("end", () => resolve(body));
    request.on("error", reject);
  });
}

function json(response, status, data) {
  response.writeHead(status, { "Content-Type":"application/json; charset=utf-8", "Cache-Control":"no-store" });
  response.end(JSON.stringify(data));
}

function postForm(url, fields) {
  return new Promise((resolve, reject) => {
    const body = new URLSearchParams(fields).toString();
    const request = https.request(url, {
      method:"POST",
      headers:{
        "Content-Type":"application/x-www-form-urlencoded",
        "Content-Length":Buffer.byteLength(body)
      }
    }, response => {
      let result = "";
      response.on("data", chunk => result += chunk);
      response.on("end", () => resolve({ status:response.statusCode, body:result }));
    });
    request.on("error", reject);
    request.write(body);
    request.end();
  });
}

async function routeRequest(request, response) {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const urlPath = decodeURIComponent(url.pathname);

  if (process.env.VERCEL && request.method === "POST" && urlPath === "/api/videos/upload-token") {
    try {
      if (!process.env.BLOB_READ_WRITE_TOKEN) {
        json(response, 503, { message:"BLOB_READ_WRITE_TOKEN Vercel ortam değişkeninde tanımlı değil." });
        return;
      }
      const { handleUpload } = require("@vercel/blob/client");
      const body = await readJson(request);
      if (body.type === "blob.generate-client-token" && !authenticatedUser(request)) {
        json(response, 401, { message:"Bu işlem için giriş yapın." });
        return;
      }
      const result = await handleUpload({
        request,
        body,
        onBeforeGenerateToken:async (_pathname, clientPayload) => {
          const user = authenticatedUser(request);
          if (!user) throw new Error("Bu işlem için giriş yapın.");
          let metadata;
          try { metadata = JSON.parse(clientPayload || "{}"); }
          catch (_) { throw new Error("Video bilgileri geçersiz."); }
          return {
            allowedContentTypes:["video/mp4", "video/webm", "video/quicktime", "video/ogg"],
            maximumSizeInBytes:100 * 1024 * 1024,
            addRandomSuffix:true,
            tokenPayload:JSON.stringify({
              userId:user.id,
              caption:String(metadata.caption || "").slice(0, 180),
              audioName:String(metadata.audioName || "").slice(0, 120)
            })
          };
        },
        onUploadCompleted:async ({ blob, tokenPayload }) => {
          const metadata = JSON.parse(tokenPayload || "{}");
          const author = database.users.find(item => item.id === metadata.userId);
          if (!author) throw new Error("Video yükleyen kullanıcı bulunamadı.");
          database.videos.push({
            id:crypto.randomUUID(),
            userId:author.id,
            caption:metadata.caption,
            url:blob.url,
            views:0,
            goalDays:7,
            goalViews:10000,
            audioName:metadata.audioName,
            likes:[],
            createdAt:new Date().toISOString()
          });
          persistDatabase();
        }
      });
      json(response, 200, result);
    } catch (error) {
      console.error("Vercel Blob upload request failed:", error);
      json(response, 500, { message:"Video yükleme bağlantısı oluşturulamadı." });
    }
    return;
  }

  if (request.method === "POST" && urlPath === "/api/auth/register") {
    try {
      const body = await readJson(request);
      const email = String(body.email || "").trim().toLowerCase();
      const name = String(body.name || "").trim().slice(0, 40);
      const password = String(body.password || "");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length < 8 || name.length < 2) {
        json(response, 400, { message:"Geçerli e-posta, en az 8 karakter şifre ve en az 2 karakter ad girin." });
        return;
      }
      if (database.users.some(user => user.email === email)) {
        json(response, 409, { message:"Bu e-posta zaten kayıtlı." });
        return;
      }
      const baseHandle = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
        .toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 20) || "kullanici";
      let handle = baseHandle;
      while (database.users.some(user => user.handle === handle)) {
        handle = `${baseHandle.slice(0, 15)}${crypto.randomBytes(2).toString("hex")}`;
      }
      const salt = crypto.randomBytes(16).toString("hex");
      const passwordHash = crypto.scryptSync(password, salt, 64).toString("hex");
      const user = {
        id:crypto.randomUUID(),
        email,
        name,
        handle,
        salt,
        passwordHash,
        createdAt:new Date().toISOString()
      };
      database.users.push(user);
      persistDatabase();
      setSession(response, request, user.id);
      json(response, 201, { user:publicUser(user, true) });
    } catch (error) {
      json(response, 500, { message:"Hesap oluşturulamadı." });
    }
    return;
  }

  if (request.method === "POST" && urlPath === "/api/auth/login") {
    try {
      const body = await readJson(request);
      const email = String(body.email || "").trim().toLowerCase();
      const user = database.users.find(item => item.email === email);
      if (!user || typeof body.password !== "string") {
        json(response, 401, { message:"E-posta veya şifre hatalı." });
        return;
      }
      const candidate = crypto.scryptSync(body.password, user.salt, 64);
      const expected = Buffer.from(user.passwordHash, "hex");
      if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate, expected)) {
        json(response, 401, { message:"E-posta veya şifre hatalı." });
        return;
      }
      setSession(response, request, user.id);
      json(response, 200, { user:publicUser(user, true) });
    } catch (_) {
      json(response, 400, { message:"Giriş isteği okunamadı." });
    }
    return;
  }

  if (urlPath.startsWith("/api/") && !urlPath.startsWith("/api/paytr/")) {
    const user = authenticatedUser(request);
    if (!user) {
      json(response, 401, { message:"Bu işlem için giriş yapın." });
      return;
    }

    if (request.method === "GET" && urlPath === "/api/me") {
      json(response, 200, {
        user:publicUser(user, true),
        coins:Number(user.coins) || 0,
        users:database.users.map(publicUser),
        follows:database.follows.filter(item => item.followerId === user.id).map(item => item.followedId),
        friends:database.follows.filter(item => item.followerId === user.id)
          .map(item => item.followedId)
          .filter(id => database.follows.some(item => item.followerId === id && item.followedId === user.id)),
        videos:database.videos.slice().sort((a,b) => b.createdAt.localeCompare(a.createdAt))
          .map(video => videoForViewer(video, user)),
        savedVideoIds:database.saved.filter(item => item.userId === user.id).map(item => item.videoId)
      });
      return;
    }

    if (request.method === "POST" && urlPath === "/api/auth/logout") {
      response.setHeader("Set-Cookie", "bmedia_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
      json(response, 200, { ok:true });
      return;
    }

    if (request.method === "POST" && urlPath === "/api/videos") {
      const contentType = String(request.headers["content-type"] || "");
      const extension = ({ "video/mp4":".mp4", "video/webm":".webm", "video/quicktime":".mov", "video/ogg":".ogv" })[contentType.split(";")[0]];
      if (!extension) {
        json(response, 415, { message:"MP4, WebM, MOV veya OGV video yükleyin." });
        return;
      }
      const filename = `${crypto.randomUUID()}${extension}`;
      const filePath = path.join(uploadsDirectory, filename);
      let size = 0;
      let tooLarge = false;
      const output = fs.createWriteStream(filePath, { flags:"wx", mode:0o600 });
      request.on("data", chunk => {
        size += chunk.length;
        if (size > 100 * 1024 * 1024 && !tooLarge) {
          tooLarge = true;
          request.unpipe(output);
          output.destroy();
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
          json(response, 413, { message:"Video 100 MB sınırını aşıyor." });
          request.resume();
        }
      });
      request.pipe(output);
      output.on("finish", () => {
        if (tooLarge) return;
        if (!size) {
          fs.unlinkSync(filePath);
          json(response, 400, { message:"Boş video yüklenemez." });
          return;
        }
        const video = {
          id:crypto.randomUUID(),
          userId:user.id,
          caption:String(url.searchParams.get("caption") || "").slice(0,180),
          url:`/uploads/${filename}`,
          views:0,
          goalDays:7,
          goalViews:10000,
          audioName:String(url.searchParams.get("audioName") || "").slice(0,120),
          likes:[],
          createdAt:new Date().toISOString()
        };
        database.videos.push(video);
        persistDatabase();
        json(response, 201, { video:videoForViewer(video, user) });
      });
      output.on("error", () => {
        if (tooLarge) return;
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        if (!response.headersSent) json(response, 500, { message:"Video sunucuya kaydedilemedi." });
      });
      request.on("error", () => {
        output.destroy();
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      });
      return;
    }

    const videoMatch = urlPath.match(/^\/api\/videos\/([0-9a-f-]+)(?:\/(like|save|comments))?$/i);
    if (videoMatch) {
      const [, videoId, action] = videoMatch;
      const video = database.videos.find(item => item.id === videoId);
      if (!video) {
        json(response, 404, { message:"Video bulunamadı." });
        return;
      }
      if (request.method === "GET" && action === "comments") {
        json(response, 200, {
          comments:database.comments.filter(comment => comment.videoId === videoId).map(comment => ({
            ...comment,
            user:publicUser(database.users.find(item => item.id === comment.userId))
          }))
        });
        return;
      }
      if (request.method === "POST" && action === "like") {
        const index = video.likes.indexOf(user.id);
        if (index >= 0) video.likes.splice(index, 1);
        else video.likes.push(user.id);
        persistDatabase();
        json(response, 200, { liked:index < 0, likes:video.likes.length });
        return;
      }
      if (request.method === "POST" && action === "save") {
        const index = database.saved.findIndex(item => item.userId === user.id && item.videoId === videoId);
        if (index >= 0) database.saved.splice(index, 1);
        else database.saved.push({ userId:user.id, videoId });
        persistDatabase();
        json(response, 200, { saved:index < 0 });
        return;
      }
      if (request.method === "POST" && action === "comments") {
        const body = await readJson(request);
        const text = String(body.text || "").trim().slice(0,160);
        if (!text) {
          json(response, 400, { message:"Yorum boş olamaz." });
          return;
        }
        const comment = { id:crypto.randomUUID(), videoId, userId:user.id, text, createdAt:new Date().toISOString() };
        database.comments.push(comment);
        persistDatabase();
        json(response, 201, { comment:{ ...comment, user:publicUser(user) } });
        return;
      }
    }

    const followMatch = urlPath.match(/^\/api\/users\/([0-9a-f-]+)\/follow$/i);
    if (request.method === "POST" && followMatch) {
      const targetId = followMatch[1];
      if (targetId === user.id || !database.users.some(item => item.id === targetId)) {
        json(response, 404, { message:"Kullanıcı bulunamadı." });
        return;
      }
      const index = database.follows.findIndex(item => item.followerId === user.id && item.followedId === targetId);
      if (index >= 0) database.follows.splice(index, 1);
      else database.follows.push({ followerId:user.id, followedId:targetId });
      persistDatabase();
      const following = index < 0;
      const mutual = database.follows.some(item => item.followerId === targetId && item.followedId === user.id);
      json(response, 200, { following, friend:following && mutual });
      return;
    }

    if (urlPath.startsWith("/api/producer/")) {
      if (publicUser(user).role !== "producer") {
        json(response, 403, { message:"Bu işlem yalnızca yapımcı hesabına açıktır." });
        return;
      }
      if (request.method === "GET" && urlPath === "/api/producer/videos") {
        json(response, 200, {
          videos:database.videos.map(video => ({
            ...video,
            author:publicUser(database.users.find(item => item.id === video.userId))
          }))
        });
        return;
      }
      const manageVideo = urlPath.match(/^\/api\/producer\/videos\/([0-9a-f-]+)$/i);
      if (request.method === "PATCH" && manageVideo) {
        const video = database.videos.find(item => item.id === manageVideo[1]);
        if (!video) {
          json(response, 404, { message:"Video bulunamadı." });
          return;
        }
        const body = await readJson(request);
        if (body.views !== undefined) video.views = Math.max(0, Math.floor(Number(body.views) || 0));
        if (body.goalDays !== undefined) video.goalDays = Math.min(365, Math.max(1, Math.floor(Number(body.goalDays) || 1)));
        if (body.goalViews !== undefined) video.goalViews = Math.max(1, Math.floor(Number(body.goalViews) || 1));
        persistDatabase();
        json(response, 200, { video:videoForViewer(video, user) });
        return;
      }
      json(response, 404, { message:"Yapımcı uç noktası bulunamadı." });
      return;
    }

    if (request.method === "GET" && urlPath === "/api/feed") {
      const follows = new Set(database.follows.filter(item => item.followerId === user.id).map(item => item.followedId));
      const videos = database.videos.slice().sort((a,b) => {
        const followPriority = Number(follows.has(b.userId)) - Number(follows.has(a.userId));
        return followPriority || b.createdAt.localeCompare(a.createdAt);
      }).map(video => videoForViewer(video, user));
      json(response, 200, { videos });
      return;
    }

    json(response, 404, { message:"API adresi bulunamadı." });
    return;
  }

  if (request.method === "POST" && urlPath === "/api/paytr/create") {
    try {
      const merchantId = process.env.PAYTR_MERCHANT_ID;
      const merchantKey = process.env.PAYTR_MERCHANT_KEY;
      const merchantSalt = process.env.PAYTR_MERCHANT_SALT;
      if (!merchantId || !merchantKey || !merchantSalt) {
        json(response, 503, {
          message:"PayTR yapılandırması eksik. PAYTR_MERCHANT_ID, PAYTR_MERCHANT_KEY ve PAYTR_MERCHANT_SALT ortam değişkenlerini girin."
        });
        return;
      }
      const body = await readJson(request);
      const coins = Number(body.coins);
      if (![100, 500, 1000, 2500, 5000, 10000].includes(coins)) {
        json(response, 400, { message:"Geçersiz jeton paketi." });
        return;
      }
      const user = authenticatedUser(request);
      if (!user) {
        json(response, 401, { message:"Ödeme başlatmak için giriş yapın." });
        return;
      }
      const merchantOid = `BIBAK-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
      const email = user.email;
      const name = user.name.slice(0,60);
      const paymentAmount = String(coins * 50);
      const testMode = process.env.PAYTR_TEST_MODE === "0" ? "0" : "1";
      const basket = Buffer.from(JSON.stringify([[`${coins} Jeton`, (coins * 50 / 100).toFixed(2), 1]])).toString("base64");
      const forwardedFor = request.headers["x-forwarded-for"];
      const userIp = String(forwardedFor || request.socket.remoteAddress || "127.0.0.1").split(",")[0].trim();
      const noInstallment = "1";
      const maxInstallment = "0";
      const currency = "TL";
      const hashString = `${merchantId}${userIp}${merchantOid}${email}${paymentAmount}${basket}${noInstallment}${maxInstallment}${currency}${testMode}`;
      const paytrToken = crypto.createHmac("sha256", merchantKey).update(
        Buffer.from(hashString + merchantSalt, "utf8")
      ).digest("base64");

      const protocol = request.headers["x-forwarded-proto"] || "http";
      const origin = `${protocol}://${request.headers.host}`;
      const result = await postForm("https://www.paytr.com/odeme/api/get-token", {
        merchant_id:merchantId,
        user_ip:userIp,
        merchant_oid:merchantOid,
        email,
        payment_type:"product",
        payment_amount:paymentAmount,
        paytr_token:paytrToken,
        basket,
        no_installment:noInstallment,
        max_installment:maxInstallment,
        currency,
        test_mode:testMode,
        user_name:name,
        user_address:"B Media kullanıcı adresi",
        user_phone:"05555555555",
        merchant_ok_url:`${origin}/`,
        merchant_fail_url:`${origin}/`,
        debug_on:"0",
        lang:"tr"
      });
      let parsed;
      try {
        parsed = JSON.parse(result.body);
      } catch (_) {
        throw new Error("PayTR geçersiz bir yanıt döndürdü.");
      }
      if (parsed.status === "success" && parsed.token) {
        database.payments.push({ merchantOid, userId:user.id, coins, amount:paymentAmount, status:"pending", paid:false });
        persistDatabase();
        json(response, 200, { token:parsed.token, merchantOid });
      } else {
        json(response, 502, { message:parsed.reason || "PayTR ödeme oturumu oluşturulamadı." });
      }
    } catch (error) {
      json(response, 500, { message:error.message || "Ödeme sunucusu hatası." });
    }
    return;
  }

  if (request.method === "GET" && urlPath.startsWith("/api/paytr/status/")) {
    const user = authenticatedUser(request);
    if (!user) {
      json(response, 401, { message:"Ödeme durumunu görmek için giriş yapın." });
      return;
    }
    const oid = urlPath.split("/").pop();
    const payment = database.payments.find(item => item.merchantOid === oid);
    if (!payment || payment.userId !== user.id) {
      json(response, 404, { message:"Ödeme bulunamadı." });
      return;
    }
    json(response, 200, { paid:!!payment.paid, coins:Number(user.coins) || 0 });
    return;
  }

  if (request.method === "POST" && urlPath === "/api/paytr/callback") {
    const fields = Object.fromEntries(new URLSearchParams(await readText(request)));
    const merchantSalt = process.env.PAYTR_MERCHANT_SALT;
    const merchantKey = process.env.PAYTR_MERCHANT_KEY;
    if (merchantSalt && merchantKey && fields.merchant_oid && fields.status && fields.total_amount && fields.hash) {
      const hash = crypto.createHmac("sha256", merchantKey)
        .update(`${fields.merchant_oid}${merchantSalt}${fields.status}${fields.total_amount}`)
        .digest("base64");
      const expectedHash = Buffer.from(hash);
      const receivedHash = Buffer.from(fields.hash);
      if (expectedHash.length === receivedHash.length && crypto.timingSafeEqual(expectedHash, receivedHash)) {
        const payment = database.payments.find(item => item.merchantOid === fields.merchant_oid);
        if (payment) {
          if (fields.status === "success" && String(fields.total_amount) !== String(payment.amount)) {
            response.writeHead(400, { "Content-Type":"text/plain" });
            response.end("FAIL");
            return;
          }
          if (fields.status === "success" && !payment.paid) {
            const user = database.users.find(item => item.id === payment.userId);
            if (!user) {
              response.writeHead(400, { "Content-Type":"text/plain" });
              response.end("FAIL");
              return;
            }
            user.coins = (Number(user.coins) || 0) + payment.coins;
            payment.paid = true;
            payment.status = "success";
            persistDatabase();
          } else if (fields.status !== "success" && payment.status === "pending") {
            payment.status = "failed";
            persistDatabase();
          }
          response.writeHead(200, { "Content-Type":"text/plain" });
          response.end("OK");
          return;
        }
      }
    }
    response.writeHead(400, { "Content-Type":"text/plain" });
    response.end("FAIL");
    return;
  }
  if (urlPath.startsWith("/uploads/")) {
    const filename = path.basename(urlPath);
    const filePath = path.join(uploadsDirectory, filename);
    if (filename !== urlPath.slice("/uploads/".length) || !fs.existsSync(filePath)) {
      response.writeHead(404);
      response.end("Not found");
      return;
    }
    response.writeHead(200, {
      "Content-Type":types[path.extname(filename)] || "application/octet-stream",
      "Cache-Control":"public, max-age=31536000, immutable",
      "X-Content-Type-Options":"nosniff"
    });
    fs.createReadStream(filePath).pipe(response);
    return;
  }
  const relative = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const filePath = path.resolve(root, relative);
  if (!filePath.startsWith(root + path.sep) && filePath !== path.join(root, "index.html")) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  fs.readFile(filePath, (error, data) => {
    if (error) {
      response.writeHead(error.code === "ENOENT" ? 404 : 500);
      response.end(error.code === "ENOENT" ? "Not found" : "Server error");
      return;
    }
    response.writeHead(200, {
      "Content-Type": types[path.extname(filePath)] || "application/octet-stream",
      "Cache-Control": "no-store"
    });
    response.end(data);
  });
}

async function handleRequest(request, response) {
  if (!process.env.VERCEL) {
    await routeRequest(request, response);
    return;
  }
  try {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (request.method === "GET" && url.pathname === "/api/health") {
      json(response, 200, {
        ok:true,
        databaseConfigured:Boolean(process.env.DATABASE_URL),
        sessionConfigured:Boolean(process.env.BMEDIA_SESSION_SECRET && Buffer.byteLength(process.env.BMEDIA_SESSION_SECRET) >= 32),
        blobConfigured:Boolean(process.env.BLOB_READ_WRITE_TOKEN),
        paytrConfigured:Boolean(process.env.PAYTR_MERCHANT_ID && process.env.PAYTR_MERCHANT_KEY && process.env.PAYTR_MERCHANT_SALT)
      });
      return;
    }
    if (!process.env.BMEDIA_SESSION_SECRET || Buffer.byteLength(process.env.BMEDIA_SESSION_SECRET) < 32) {
      throw new Error("BMEDIA_SESSION_SECRET en az 32 bayt olmalıdır.");
    }
    await withNeonDatabase(() => routeRequest(request, response));
  } catch (error) {
    console.error("Vercel request failed:", error);
    if (!response.headersSent) {
      json(response, 503, {
        message:"Sunucu yapılandırması tamamlanamadı. Vercel Logs ve DATABASE_URL / BMEDIA_SESSION_SECRET ayarlarını kontrol edin.",
        detail:error.message,
        required:["DATABASE_URL", "BMEDIA_SESSION_SECRET"],
        checks:{
          databaseConfigured:Boolean(process.env.DATABASE_URL),
          sessionConfigured:Boolean(process.env.BMEDIA_SESSION_SECRET && Buffer.byteLength(process.env.BMEDIA_SESSION_SECRET) >= 32)
        }
      });
    } else {
      response.destroy(error);
    }
  }
}

if (require.main === module) {
  http.createServer(handleRequest).listen(port, "0.0.0.0", () => {
    console.log(`B Media is running at http://localhost:${port}`);
  });
}

module.exports = handleRequest;
