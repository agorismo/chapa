const port = Number(process.env.PORT || 3000);
if (!Number.isInteger(port) || port < 1 || port > 65535)
  throw new Error("PORT inválida.");
const url = new URL(
  process.env.APP_ORIGIN || process.env.RENDER_EXTERNAL_URL || `http://localhost:${port}`,
);
if (
  !["http:", "https:"].includes(url.protocol) ||
  url.href !== url.origin + "/" ||
  (process.env.NODE_ENV === "production" && url.protocol !== "https:")
)
  throw new Error("APP_ORIGIN inválida.");
export const config = {
  origin: url.origin,
  secure: url.protocol === "https:",
  host: process.env.HOST || "127.0.0.1",
  port,
  cookie: url.protocol === "https:" ? "__Host-chapa" : "chapa_session",
};
