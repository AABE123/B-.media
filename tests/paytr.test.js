const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "b-media-paytr-test-"));
process.env.BMEDIA_DATA_DIR = dataDirectory;
process.env.PAYTR_MERCHANT_ID = "test-merchant";
process.env.PAYTR_MERCHANT_KEY = "test-key";
process.env.PAYTR_MERCHANT_SALT = "test-salt";
process.env.PAYTR_TEST_MODE = "1";
delete process.env.VERCEL;

const https = require("node:https");
const originalHttpsRequest = https.request;
const handleRequest = require("../api");
const server = http.createServer(handleRequest);
let sentFields;

https.request = (_url, _options, callback) => {
  let requestBody = "";
  const request = new EventEmitter();
  request.write = chunk => { requestBody += chunk; };
  request.end = () => {
    sentFields = Object.fromEntries(new URLSearchParams(requestBody));
    const response = Readable.from([JSON.stringify({ status:"success", token:"mock-paytr-token" })]);
    response.statusCode = 200;
    callback(response);
  };
  return request;
};

async function request(url, { method = "GET", body, cookie, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, {
      method,
      headers:{
        ...(cookie ? { Cookie:cookie } : {}),
        ...headers
      }
    }, response => {
      let responseBody = "";
      response.setEncoding("utf8");
      response.on("data", chunk => responseBody += chunk);
      response.on("end", () => resolve({
        status:response.statusCode,
        body:responseBody,
        data:(() => { try { return JSON.parse(responseBody); } catch (_) { return {}; } })(),
        cookie:response.headers["set-cookie"]?.[0]?.split(";")[0]
      }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

async function run() {
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const rewrittenApi = await request(`${base}/api/index?route=me`);
    assert.equal(rewrittenApi.status, 401);
    const invalidRoute = await request(`${base}/api/index?route=../../server.js`);
    assert.equal(invalidRoute.status, 400);

    const unauthenticated = await request(`${base}/api/paytr/create`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({ coins:500 })
    });
    assert.equal(unauthenticated.status, 401);

    const registration = await request(`${base}/api/auth/register`, {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({ email:"paytr@example.test", name:"PayTR Test", password:"test-password-123" })
    });
    assert.equal(registration.status, 201);

    const created = await request(`${base}/api/paytr/create`, {
      method:"POST",
      cookie:registration.cookie,
      headers:{
        "Content-Type":"application/json",
        "X-Forwarded-For":"203.0.113.45, 10.0.0.1",
        "X-Forwarded-Proto":"https"
      },
      body:JSON.stringify({ coins:500, email:"changed@example.test" })
    });
    assert.equal(created.status, 200);
    assert.equal(created.data.token, "mock-paytr-token");
    assert.equal(sentFields.user_ip, "203.0.113.45");
    assert.equal(sentFields.email, "paytr@example.test");
    assert.equal(sentFields.payment_amount, "25000");
    assert.equal(sentFields.no_installment, "1");
    assert.equal(sentFields.max_installment, "0");
    assert.deepEqual(JSON.parse(Buffer.from(sentFields.basket, "base64").toString("utf8")), [["500 Jeton", "250.00", 1]]);

    const expectedToken = crypto.createHmac("sha256", process.env.PAYTR_MERCHANT_KEY)
      .update([
        sentFields.merchant_id,
        sentFields.user_ip,
        sentFields.merchant_oid,
        sentFields.email,
        sentFields.payment_amount,
        sentFields.basket,
        sentFields.no_installment,
        sentFields.max_installment,
        sentFields.currency,
        sentFields.test_mode,
        process.env.PAYTR_MERCHANT_SALT
      ].join(""))
      .digest("base64");
    assert.equal(sentFields.paytr_token, expectedToken);

    const callbackFields = {
      merchant_oid:sentFields.merchant_oid,
      status:"success",
      total_amount:sentFields.payment_amount
    };
    callbackFields.hash = crypto.createHmac("sha256", process.env.PAYTR_MERCHANT_KEY)
      .update(`${callbackFields.merchant_oid}${process.env.PAYTR_MERCHANT_SALT}${callbackFields.status}${callbackFields.total_amount}`)
      .digest("base64");
    const callbackBody = new URLSearchParams(callbackFields).toString();
    const callback = () => request(`${base}/api/paytr/callback`, {
      method:"POST",
      headers:{ "Content-Type":"application/x-www-form-urlencoded" },
      body:callbackBody
    });
    const invalidHash = await request(`${base}/api/paytr/callback`, {
      method:"POST",
      headers:{ "Content-Type":"application/x-www-form-urlencoded" },
      body:new URLSearchParams({ ...callbackFields, hash:"invalid" }).toString()
    });
    assert.equal(invalidHash.body, "FAIL");

    const wrongAmount = { ...callbackFields, total_amount:"1" };
    wrongAmount.hash = crypto.createHmac("sha256", process.env.PAYTR_MERCHANT_KEY)
      .update(`${wrongAmount.merchant_oid}${process.env.PAYTR_MERCHANT_SALT}${wrongAmount.status}${wrongAmount.total_amount}`)
      .digest("base64");
    const amountMismatch = await request(`${base}/api/paytr/callback`, {
      method:"POST",
      headers:{ "Content-Type":"application/x-www-form-urlencoded" },
      body:new URLSearchParams(wrongAmount).toString()
    });
    assert.equal(amountMismatch.body, "FAIL");

    assert.equal((await callback()).body, "OK");
    assert.equal((await callback()).body, "OK");

    const status = await request(`${base}/api/paytr/status/${encodeURIComponent(sentFields.merchant_oid)}`, {
      cookie:registration.cookie
    });
    assert.equal(status.status, 200);
    assert.equal(status.data.paid, true);
    assert.equal(status.data.coins, 500);
    console.log("✅ PayTR token imzası, bildirim doğrulaması ve tek seferlik jeton yükleme geçti");
  } finally {
    https.request = originalHttpsRequest;
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dataDirectory, { recursive:true, force:true });
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
