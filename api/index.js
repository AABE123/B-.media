const handleRequest = require("../server");

module.exports = (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host}`);
  const route = url.searchParams.get("route");
  if (route === null) return handleRequest(request, response);

  const segments = route.split("/");
  if (!segments.length || segments.some(segment => !/^[a-zA-Z0-9_-]+$/.test(segment))) {
    response.writeHead(400, { "Content-Type":"application/json; charset=utf-8" });
    response.end(JSON.stringify({ message:"Geçersiz API yolu." }));
    return;
  }

  url.searchParams.delete("route");
  request.url = `/api/${route}${url.search}`;
  return handleRequest(request, response);
};
