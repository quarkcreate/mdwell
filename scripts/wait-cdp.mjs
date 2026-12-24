// 等待 Tauri 窗口的 WebView2 CDP 端口就绪（默认 9222）
const base = `http://127.0.0.1:${process.env.CDP_PORT ?? "9222"}`;
const deadline = Date.now() + Number(process.env.WAIT_MS ?? 600_000);

while (Date.now() < deadline) {
  try {
    const res = await fetch(`${base}/json/version`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) {
      const list = await (await fetch(`${base}/json/list`)).json();
      console.log("CDP_READY");
      console.log(
        JSON.stringify(
          list.map((t) => ({ type: t.type, title: t.title, url: t.url })),
          null,
          2,
        ),
      );
      process.exit(0);
    }
  } catch {
    /* 还没起来 */
  }
  await new Promise((r) => setTimeout(r, 3000));
}

console.log("CDP_TIMEOUT");
process.exit(1);
