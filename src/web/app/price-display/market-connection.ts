import { HubConnectionBuilder, HubConnectionState, HttpTransportType, LogLevel } from "@microsoft/signalr";

// Kamu verisi. İlk bağlantı ve yeniden bağlantı aynı şube aboneliğini kurar.
export function connectMarket(url: string, slug: string, receive: (value: unknown) => void,
  state: (live: boolean) => void, check: (version: number) => void) {
  // Ağdaki bir TV için localhost TV'nin kendisidir. Sunucunun yerel adresini orada kullanma.
  const loopback = ["localhost", "127.0.0.1", "[::1]"];
  const target = new URL(url, window.location.origin);
  const useProxy = loopback.includes(target.hostname) && !loopback.includes(window.location.hostname);
  const link = new HubConnectionBuilder()
    .withUrl(useProxy ? "/hubs/prices" : target.href, {
      transport: HttpTransportType.WebSockets, skipNegotiation: true, withCredentials: false,
    })
    .configureLogging(LogLevel.None)
    .withAutomaticReconnect([700, 1500, 3000])
    .build();
  let disposed = false;
  let subscribed = false;
  let retry: number | undefined;
  let watchdog: number | undefined;
  let available = false;

  function monitor(ready: boolean) {
    available = ready;
    window.clearTimeout(watchdog);
    if (ready) watchdog = window.setTimeout(() => state(false), 5_000);
    state(ready);
  }

  function offline() {
    subscribed = false;
    if (!disposed) monitor(false);
  }

  function retryLater() {
    if (disposed || retry !== undefined) return;
    retry = window.setTimeout(() => {
      retry = undefined;
      void start();
    }, 30_000);
  }

  async function subscribe() {
    try {
      const ready = await link.invoke<boolean>("Subscribe", slug);
      if (disposed || link.state !== HubConnectionState.Connected) return;
      subscribed = true;
      monitor(ready);
    } catch {
      if (!disposed) await link.stop();
    }
  }

  async function start() {
    try {
      await link.start();
      if (!disposed) await subscribe();
    } catch {
      offline();
      retryLater();
    }
  }

  link.on("Prices", (data: unknown) => {
    if (!disposed && subscribed) receive(data);
  });
  link.on("StreamState", (ready: boolean) => {
    if (!disposed && subscribed) monitor(ready);
  });
  link.on("MarketVersion", (version: number) => {
    if (disposed || !subscribed || !available || !Number.isSafeInteger(version) || version < 0) return;
    monitor(true);
    check(version);
  });
  link.onreconnecting(offline);
  link.onreconnected(subscribe);
  link.onclose(() => { offline(); retryLater(); });
  void start();

  return () => {
    disposed = true;
    window.clearTimeout(retry);
    window.clearTimeout(watchdog);
    void link.stop();
  };
}
