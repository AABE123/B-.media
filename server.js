const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const https = require("node:https");

const root = __dirname;
try {
  const envFile = fs.readFileSync(path.join(root, ".env"), "utf8");
  for (const line of envFile.split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)\=(.*)$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^['"]|['"]$/g, "");
  }
} catch (_) {}
const port = Number(process.env.PORT) || 8080;
const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json"
};

const pendingPayments = new Map();

function readJson(request) {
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

http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const urlPath = decodeURIComponent(url.pathname);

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
      if (!Number.isInteger(coins) || coins < 100) {
        json(response, 400, { message:"Geçersiz jeton paketi." });
        return;
      }
      const merchantOid = `BIBAK-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
      const email = String(body.email || "customer@bibak.local").slice(0,254);
      const name = String(body.name || "B Media Kullanıcısı").slice(0,100);
      const paymentAmount = String(coins * 50);
      const testMode = process.env.PAYTR_TEST_MODE === "0" ? "0" : "1";
      const basket = Buffer.from(JSON.stringify([[`${coins} Jeton`, `${(coins * 50 / 100).toFixed(2)} TL`, 1]])).toString("base64");
      const hashString = `${merchantId}${merchantOid}${email}${paymentAmount}${basket}${"0"}${"1"}${"TL"}${testMode}`;
      const paytrToken = crypto.createHmac("sha256", merchantKey).update(
        Buffer.from(hashString + merchantSalt, "utf8")
      ).digest("base64");

      const protocol = request.headers["x-forwarded-proto"] || "http";
      const origin = `${protocol}://${request.headers.host}`;
      const result = await postForm("https://www.paytr.com/odeme/api/get-token", {
        merchant_id:merchantId,
        user_ip:request.socket.remoteAddress || "127.0.0.1",
        merchant_oid:merchantOid,
        email,
        payment_type:"product",
        payment_amount:paymentAmount,
        paytr_token:paytrToken,
        basket,
        no_installment:"1",
        max_installment:"1",
        currency:"TL",
        test_mode:testMode,
        user_name:name,
        user_address:"B Media kullanıcı adresi",
        user_phone:"05555555555",
        merchant_ok_url:`${origin}/`,
        merchant_fail_url:`${origin}/`,
        merchant_callback_url:`${origin}/api/paytr/callback`,
        debug_on:"0",
        lang:"tr"
      });
      const parsed = Object.fromEntries(new URLSearchParams(result.body));
      if (parsed.status === "success" && parsed.token) {
        pendingPayments.set(merchantOid, { coins, paid:false });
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
    const oid = urlPath.split("/").pop();
    const payment = pendingPayments.get(oid);
    json(response, 200, { paid:!!payment?.paid, coins:payment?.coins || 0 });
    return;
  }

  if (request.method === "POST" && urlPath === "/api/paytr/callback") {
    let body = "";
    request.on("data", chunk => body += chunk);
    request.on("end", () => {
      const fields = Object.fromEntries(new URLSearchParams(body));
      const merchantSalt = process.env.PAYTR_MERCHANT_SALT;
      if (merchantSalt) {
        const hash = crypto.createHmac("sha256", process.env.PAYTR_MERCHANT_KEY)
          .update(`${fields.merchant_oid}${fields.merchant_sale_status || fields.status || ""}${fields.total_amount || ""}${merchantSalt}`)
          .digest("base64");
        if (hash === fields.hash && (fields.merchant_sale_status === "success" || fields.status === "success")) {
          const payment = pendingPayments.get(fields.merchant_oid);
          if (payment) payment.paid = true;
          response.writeHead(200, { "Content-Type":"text/plain" });
          response.end("OK");
          return;
        }
      }
      response.writeHead(400, { "Content-Type":"text/plain" });
      response.end("FAIL");
    });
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
}).listen(port, "0.0.0.0", () => {
  console.log(`B Media is running at http://localhost:${port}`);
});
