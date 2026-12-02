/**
 * Minimal UI localisation (English source strings, Turkish translations).
 * The language follows the browser UI language (chrome.i18n.getUILanguage);
 * untranslated strings fall back to English. Agent-facing tool output stays
 * English on purpose (models and scripts parse it).
 */

const TR: Record<string, string> = {
  // ---- Side Panel ----
  "Accept": "Kabul et",
  "Action target preview": "İşlem hedefi önizlemesi",
  "Activity": "Etkinlik",
  "Agent idle · no actions yet in this session": "Ajan boşta · bu oturumda henüz işlem yok",
  "Agent idle · last action {ago} ago": "Ajan boşta · son işlem {ago} önce",
  "Agent active: {label}{where} · {ago} · via {source}{extra}": "Ajan çalışıyor: {label}{where} · {ago} · {source} üzerinden{extra}",
  " · tab #{id}{title}": " · sekme #{id}{title}",
  "Paused — you have control. Agent calls wait until you resume.": "Duraklatıldı — kontrol sizde. Ajan çağrıları siz devam ettirene kadar bekler.",
  "Allow Once": "Bir kez izin ver",
  "Browse": "Göz at",
  "Capture screenshot": "Ekran görüntüsü al",
  "Capture": "Yakala",
  "Captured browser viewport": "Yakalanan tarayıcı görünümü",
  "Clear log": "Kaydı temizle",
  "Clear": "Temizle",
  "Close tab": "Sekmeyi kapat",
  "Completed": "Tamamlandı",
  "Console": "Konsol",
  "Copied": "Kopyalandı",
  "Copy": "Kopyala",
  "Copied [{x}, {y}]": "Kopyalandı [{x}, {y}]",
  "Click image to copy [x, y]": "[x, y] kopyalamak için görsele tıklayın",
  "Date & Time": "Tarih ve saat",
  "Day of month": "Ayın günü",
  "Day": "Gün",
  "Delete shortcut": "Kısayolu sil",
  "Deny": "Reddet",
  "Dialogs": "Diyaloglar",
  "Dismiss": "Kapat",
  "Every (minutes)": "Her (dakika)",
  "Execution Log ({n})": "Çalıştırma Kaydı ({n})",
  "Export log as JSON": "Kaydı JSON olarak dışa aktar",
  "Export": "Dışa aktar",
  "Filter console output...": "Konsol çıktısını filtrele...",
  "Filter request URL...": "İstek URL'sini filtrele...",
  "Flows": "Akışlar",
  "Focus tab": "Sekmeye geç",
  "Form": "Form",
  "Frame": "Kare",
  "Frames (#{id})": "Çerçeveler (#{id})",
  "Frequency": "Sıklık",
  "GIF Recorder": "GIF Kaydedici",
  "Hand control back to the agent": "Kontrolü ajana geri ver",
  "Hide list": "Listeyi gizle",
  "Inspect": "İncele",
  "Name this workflow...": "Bu iş akışına ad verin...",
  "Network": "Ağ",
  "New Shortcut": "Yeni Kısayol",
  "New Tab": "Yeni Sekme",
  "No console messages captured on this tab.": "Bu sekmede yakalanmış konsol mesajı yok.",
  "No network requests captured on this tab.": "Bu sekmede yakalanmış ağ isteği yok.",
  "No open JavaScript dialog on this tab.": "Bu sekmede açık JavaScript diyaloğu yok.",
  "No saved shortcuts yet.": "Henüz kayıtlı kısayol yok.",
  "No tool executions recorded yet.": "Henüz kaydedilmiş araç çalıştırması yok.",
  "No tools match your search.": "Aramanızla eşleşen araç yok.",
  "Open Settings": "Ayarları aç",
  "Open Tabs ({n})": "Açık Sekmeler ({n})",
  "Pause the agent and take control": "Ajanı duraklat ve kontrolü al",
  "Pending Approvals ({n})": "Bekleyen Onaylar ({n})",
  "{n} approval waiting": "{n} onay bekliyor",
  "Record": "Kaydet",
  "Refresh tabs": "Sekmeleri yenile",
  "Refresh": "Yenile",
  "Resume": "Devam et",
  "Review": "İncele",
  "Run shortcut": "Kısayolu çalıştır",
  "Run {name}": "{name} çalıştır",
  "Running...": "Çalışıyor...",
  "Save Shortcut": "Kısayolu Kaydet",
  "Save": "Kaydet",
  "Saved Shortcuts ({n})": "Kayıtlı Kısayollar ({n})",
  "Schedule recurring alarm": "Yinelenen zamanlama",
  "Search {n} tools...": "{n} araçta ara...",
  "Select option...": "Seçenek seçin...",
  "Select refresh to inspect frames.": "Çerçeveleri görmek için yenileyin.",
  "Shortcut name": "Kısayol adı",
  "Show the tab the agent is working in": "Ajanın çalıştığı sekmeyi göster",
  "Show": "Göster",
  "Start": "Başlat",
  "Stop running automation": "Çalışan otomasyonu durdur",
  "Stop": "Durdur",
  "Structured payload": "Yapılandırılmış veri",
  "Sun": "Paz",
  "Mon": "Pzt",
  "Tue": "Sal",
  "Wed": "Çar",
  "Thu": "Per",
  "Fri": "Cum",
  "Sat": "Cmt",
  "Tabs": "Sekmeler",
  "Take over": "Kontrolü al",
  "Target tab": "Hedef sekme",
  "Time": "Saat",
  "Tool Catalog": "Araç Kataloğu",
  "Tools": "Araçlar",
  "Trust Domain": "Alan adına güven",
  "Unknown error": "Bilinmeyen hata",
  "Untitled": "Başlıksız",
  "Workflow Recorder": "İş Akışı Kaydedici",
  "Captures clicks, typing (passwords masked as {{password}}), selects, keys, scrolls, uploads and page navigations.":
    "Tıklamaları, yazmayı (parolalar {{password}} olarak maskelenir), seçimleri, tuşları, kaydırmayı, yüklemeleri ve sayfa geçişlerini kaydeder.",
  "REC · {n} steps": "KAYIT · {n} adım",
  "{n} steps": "{n} adım",
  "REC · {n} frames": "KAYIT · {n} kare",
  "{n} frames": "{n} kare",
  "{n} steps · {schedule}": "{n} adım · {schedule}",
  "Steps JSON is invalid: {error}": "Adımlar JSON'u geçersiz: {error}",
  "Native Host: {state} (click to ping)": "Native Host: {state} (sınamak için tıklayın)",

  // ---- Options ----
  "API Token (HTTP / CLI / MCP / WebSocket)": "API Token (HTTP / CLI / MCP / WebSocket)",
  "Access & Tab Grouping": "Erişim ve Sekme Gruplama",
  "Access & Tabs": "Erişim ve Sekmeler",
  "All Open Windows & Tabs": "Tüm Açık Pencereler ve Sekmeler",
  "Always Allowed Patterns": "Her Zaman İzinli Desenler",
  "Animates cursor travel before clicks and scrolls.": "Tıklama ve kaydırmalardan önce imleç hareketini canlandırır.",
  "Ask Per Domain": "Alan Adı Başına Sor",
  "Auto-close agent tabs (sec, 0=stay)": "Ajan sekmelerini otomatik kapat (sn, 0=kalsın)",
  "Auto-connect WebSocket on startup": "Başlangıçta WebSocket'e otomatik bağlan",
  "Auto-detach debugger (sec, 0=stay)": "Debugger'ı otomatik ayır (sn, 0=kalsın)",
  "Auto-group Browsme tabs": "Browsme sekmelerini otomatik grupla",
  "Auto-hide indicators (sec)": "Göstergeleri otomatik gizle (sn)",
  "Autonomous": "Otonom",
  "Blocked URL Patterns": "Engellenen URL Desenleri",
  "Both": "İkisi de",
  "Bridge & MCP": "Köprü ve MCP",
  "Chrome starts com.browsme.host automatically and exposes http://127.0.0.1:9229.":
    "Chrome com.browsme.host'u otomatik başlatır ve http://127.0.0.1:9229 adresini açar.",
  "Clear Trusted Domains ({n})": "Güvenilen Alan Adlarını Temizle ({n})",
  "Configure browser access boundaries, security policies, local bridge connectivity, and idle behavior.":
    "Tarayıcı erişim sınırlarını, güvenlik politikalarını, yerel köprü bağlantısını ve boşta davranışını yapılandırın.",
  "Configure on-page overlays and automatic detach/tab cleanup when automation finishes.":
    "Sayfa üstü katmanları ve otomasyon bitince otomatik ayırma/sekme temizliğini yapılandırın.",
  "Confirm Sensitive": "Hassas İşlemleri Onayla",
  "Connect WebSocket": "WebSocket'e Bağlan",
  "Control which tabs Browsme can reach and how newly opened tabs are organized.":
    "Browsme'nin hangi sekmelere erişebileceğini ve yeni sekmelerin nasıl düzenleneceğini belirleyin.",
  "Define approval prompts and wildcard host rules.": "Onay istemlerini ve joker karakterli host kurallarını tanımlayın.",
  "Delete": "Sil",
  "Disconnect WebSocket": "WebSocket Bağlantısını Kes",
  "Displays brief action captions near the cursor.": "İmlecin yanında kısa işlem açıklamaları gösterir.",
  "Embedded HTTP / CLI / MCP endpoint listening at {url}": "Gömülü HTTP / CLI / MCP uç noktası {url} adresinde dinliyor",
  "Enable when running a persistent external WebSocket daemon.": "Kalıcı harici bir WebSocket sunucusu çalıştırıyorsanız açın.",
  "Export Settings JSON": "Ayarları JSON Olarak Dışa Aktar",
  "Extension Settings": "Eklenti Ayarları",
  "External Bridge & Native Messaging": "Harici Köprü ve Native Messaging",
  "Floating action labels": "Yüzen işlem etiketleri",
  "Full browser access while separating Browsme tabs into a group.": "Browsme sekmelerini bir grupta ayırırken tam tarayıcı erişimi.",
  "Generate": "Oluştur",
  "Group Color": "Grup Rengi",
  "Group Title": "Grup Başlığı",
  "Highlights active external automation around the page edge.": "Aktif harici otomasyonu sayfa kenarında vurgular.",
  "Indicators & Idle": "Göstergeler ve Boşta",
  "Isolated Tab Group Only": "Yalnızca Ayrı Sekme Grubu",
  "JSON-RPC Tool Request Envelope": "JSON-RPC Araç İsteği Zarfı",
  "Masks passwords and OTP fields in the accessibility tree.": "Erişilebilirlik ağacında parola ve OTP alanlarını maskeler.",
  "Native Host serves the local HTTP/CLI/MCP bridge on http://127.0.0.1:9229 automatically without a separate daemon.":
    "Native Host, ayrı bir sunucu gerektirmeden http://127.0.0.1:9229 üzerinde yerel HTTP/CLI/MCP köprüsünü otomatik sunar.",
  "Native Messaging Host": "Native Messaging Host",
  "Optional token": "İsteğe bağlı token",
  "Permissions & URL Guardrails": "İzinler ve URL Korumaları",
  "Permissions": "İzinler",
  "Phantom cursor & click ripples": "Hayalet imleç ve tıklama dalgaları",
  "Ping Native Host": "Native Host'u Sına",
  "Place newly opened tabs and popups into a dedicated colored tab group.": "Yeni açılan sekmeleri ve pencereleri renkli ayrı bir sekme grubuna koyar.",
  "Prompts before JS eval, uploads, cookies, storage, or dialogs.": "JS çalıştırma, yükleme, çerez, depolama ve diyaloglardan önce sorar.",
  "Prompts once per domain until trusted.": "Güvenilene kadar her alan adı için bir kez sorar.",
  "Recommended. Embedded HTTP/CLI/MCP bridge on 127.0.0.1:9229 via Chrome stdio.": "Önerilen. Chrome stdio üzerinden 127.0.0.1:9229'da gömülü HTTP/CLI/MCP köprüsü.",
  "Redact sensitive inputs": "Hassas girdileri gizle",
  "Remote / Docker / standalone bridge daemon mode without Native Host.": "Native Host olmadan uzak / Docker / bağımsız köprü sunucusu modu.",
  "Restricts Browsme strictly to tabs inside its managed group.": "Browsme'yi yalnızca kendi grubundaki sekmelerle sınırlar.",
  "Run Native Host stdio alongside a standalone WebSocket connection.": "Native Host stdio'yu bağımsız bir WebSocket bağlantısıyla birlikte çalıştırır.",
  "Runs all tools immediately except blocked URLs.": "Engellenen URL'ler dışında tüm araçları hemen çalıştırır.",
  "Save Access Settings": "Erişim Ayarlarını Kaydet",
  "Save Bridge": "Köprüyü Kaydet",
  "Save Indicator Settings": "Gösterge Ayarlarını Kaydet",
  "Save Permissions": "İzinleri Kaydet",
  "Scheduled Shortcuts & Backup": "Zamanlanmış Kısayollar ve Yedek",
  "Schedules & Backup": "Zamanlamalar ve Yedek",
  "Settings saved": "Ayarlar kaydedildi",
  "Shows what the agent is doing (e.g. “Clicking”) with a Stop button at the top of the page.":
    "Ajanın ne yaptığını (ör. “Tıklıyor”) sayfanın üstünde Durdur düğmesiyle gösterir.",
  "Status banner pill": "Durum bandı",
  "Viewport border glow": "Görünüm kenarı parlaması",
  "Visual Indicators & Idle Cleanup": "Görsel Göstergeler ve Boşta Temizlik",
  "WebSocket Bridge URL": "WebSocket Köprü URL'si",
  "When set, every local bridge request must send this token. Use it as BROWSME_TOKEN for the CLI and MCP server. Empty = any local process may control the browser.":
    "Ayarlıysa her yerel köprü isteği bu token'ı göndermelidir. CLI ve MCP sunucusu için BROWSME_TOKEN olarak kullanın. Boş = yerel her süreç tarayıcıyı kontrol edebilir.",
  "{n} saved workflow shortcut(s).": "{n} kayıtlı iş akışı kısayolu.",
  "The native host does not allow this extension ID yet": "Native host bu eklenti kimliğine henüz izin vermiyor",
  "The Browsme native host is not installed": "Browsme native host kurulu değil",
  "Register this installation (ID {id}) once from your browsme folder, then click Ping Native Host:":
    "Bu kurulumu (kimlik {id}) browsme klasörünüzden bir kez kaydedin, ardından Native Host'u Sına'ya tıklayın:",
  "Install the local bridge once (Node.js 20+), then click Ping Native Host:":
    "Yerel köprüyü bir kez kurun (Node.js 20+), ardından Native Host'u Sına'ya tıklayın:",
  "Agents work only in their own tabs": "Ajanlar yalnızca kendi sekmelerinde çalışsın",
  "Each agent session works only inside its own tab group named after it (e.g. \u201cClaude Code \u00b7 3fa2\u201d) and cannot see or touch your other tabs. To share a tab with an agent, drag it into that group; drag it out to take it back.":
    "Her ajan oturumu yalnızca kendi adını taşıyan sekme grubunda çalışır (ör. \u201cClaude Code \u00b7 3fa2\u201d) ve diğer sekmelerinizi göremez, dokunamaz. Bir sekmeyi ajanla paylaşmak için o gruba sürükleyin; geri almak için gruptan çıkarın.",
  "Agent active ({session}): {label}{where} · {ago}{extra}": "Ajan çalışıyor ({session}): {label}{where} · {ago}{extra}",

  // ---- Page overlays (content scripts) ----
  "Browsme is active": "Browsme çalışıyor",
  "Move banner top/bottom": "Bandı yukarı/aşağı taşı",
  "Pause the agent so you can use this page; resume to hand control back":
    "Bu sayfayı kullanabilmeniz için ajanı duraklatın; kontrolü geri vermek için devam ettirin",
  "Paused — you have control": "Duraklatıldı — kontrol sizde",
  "Browsme is active in this tab group": "Browsme bu sekme grubunda çalışıyor",
  "Go to tab": "Sekmeye git",
  "Recording • {n} step(s)": "Kaydediliyor • {n} adım",

  // ---- Background (notifications, banner action labels) ----
  "Browsme Approval Needed": "Browsme Onay Bekliyor",
  "{tool} on {domain}": "{domain} üzerinde {tool}",
  "Click to review in the Side Panel": "Yan panelde incelemek için tıklayın",
  "Allow once": "Bir kez izin ver",
  "Clicking": "Tıklıyor",
  "Right-clicking": "Sağ tıklıyor",
  "Middle-clicking": "Orta tıklıyor",
  "Double-clicking": "Çift tıklıyor",
  "Triple-clicking": "Üç kez tıklıyor",
  "Dragging": "Sürüklüyor",
  "Moving pointer": "İmleci taşıyor",
  "Hovering": "Üzerine geliyor",
  "Scrolling": "Kaydırıyor",
  "Scrolling to element": "Öğeye kaydırıyor",
  "Typing": "Yazıyor",
  "Pressing keys": "Tuşlara basıyor",
  "Holding key": "Tuşu basılı tutuyor",
  "Waiting": "Bekliyor",
  "Taking screenshot": "Ekran görüntüsü alıyor",
  "Zooming screenshot": "Ekran görüntüsünü yakınlaştırıyor",
  "Navigating": "Sayfaya gidiyor",
  "Reading page": "Sayfayı okuyor",
  "Finding element": "Öğe arıyor",
  "Filling form": "Form dolduruyor",
  "Reading text": "Metni okuyor",
  "Running script": "Betik çalıştırıyor",
  "Extracting table": "Tablo çıkarıyor",
  "Waiting for page": "Sayfayı bekliyor",
  "Uploading file": "Dosya yüklüyor",
  "Uploading image": "Görsel yüklüyor",
  "Printing PDF": "PDF oluşturuyor",
  "Emulating device": "Cihaz taklit ediyor",
  "Reading console": "Konsolu okuyor",
  "Reading network": "Ağı okuyor",
  "Reading response": "Yanıtı okuyor",
  "Intercepting network": "Ağa müdahale ediyor",
  "Handling dialog": "Diyaloğu yanıtlıyor",
  "Reading storage": "Depolamayı okuyor",
  "Opened tab": "Sekme açtı",
  "Fill input": "Alanı dolduruyor",
  "Upload file": "Dosya yüklüyor",
  "Drop file": "Dosya bırakıyor",
  "Drag": "Sürükle",
  "Drop": "Bırak"
};

function detectLanguage(): "tr" | "en" {
  let lang = "";
  try {
    lang = (globalThis as { chrome?: typeof chrome }).chrome?.i18n?.getUILanguage?.() ?? "";
  } catch {
    lang = "";
  }
  if (!lang && typeof navigator !== "undefined") lang = navigator.language || "";
  return lang.toLowerCase().startsWith("tr") ? "tr" : "en";
}

let currentLang: "tr" | "en" | undefined;

export function uiLanguage(): "tr" | "en" {
  currentLang ??= detectLanguage();
  return currentLang;
}

/** For tests. */
export function setUiLanguage(lang: "tr" | "en" | undefined): void {
  currentLang = lang;
}

export function t(source: string, vars?: Record<string, string | number>): string {
  const template = uiLanguage() === "tr" ? (TR[source] ?? source) : source;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

export const TRANSLATED_KEYS = Object.keys(TR);
