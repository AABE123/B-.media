const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const avatars = [
  "linear-gradient(135deg,#ffb36b,#fe2c55)",
  "linear-gradient(135deg,#25f4ee,#3458d1)",
  "linear-gradient(135deg,#b76cff,#ff6f91)",
  "linear-gradient(135deg,#72d572,#16898a)"
];

const state = {
  users: [],
  currentUser: null,
  authMode: "login",
  following: [],
  followers: {},
  friends: [],
  coins: 0,
  activeVideo: 0,
  uploadedVideos: [],
  comments: {},
  chats: {},
  likes: {},
  saved: {},
  viewGoals: { days: 7, views: 10000 },
  liveStreams: []
};

let liveChannel = null;
let localLiveStream = null;
let livePeers = new Map();
let cameraStream = null;
let mediaRecorder = null;
let recordedChunks = [];
let pendingRecordedVideo = null;
let activeChatUserId = null;

const seedUsers = [
];

const seedVideos = [
];

function loadStore() {
  try {
    const saved = JSON.parse(localStorage.getItem("bibak-store"));
    if (saved) {
      state.chats = saved.chats || {};
      state.coins = Number(saved.coins) || 0;
    }
  } catch (_) {}
  state.users = [];
  state.uploadedVideos = [];
  state.comments ||= {};
  state.chats ||= {};
  state.likes ||= {};
  state.saved ||= {};
  state.following ||= [];
  state.followers ||= {};
  state.friends ||= [];
  state.viewGoals ||= { days: 7, views: 10000 };
  state.coins = Number(state.coins) || 0;
}

function saveStore() {
  localStorage.setItem("bibak-store", JSON.stringify({
    coins: state.coins,
    chats: state.chats
  }));
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials:"same-origin",
    ...options,
    headers:{
      ...(options.body instanceof Blob ? {} : { "Content-Type":"application/json" }),
      ...(options.headers || {})
    }
  });
  let data;
  try { data = await response.json(); }
  catch (_) { data = {}; }
  if (!response.ok) throw new Error(data.message || `Sunucu hatası (${response.status})`);
  return data;
}

function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 2200);
}

function formatNumber(value) {
  if (value >= 1000000) return `${(value/1000000).toFixed(1).replace(".0","")}M`;
  if (value >= 1000) return `${(value/1000).toFixed(value >= 10000 ? 0 : 1).replace(".0","")}K`;
  return String(value);
}

function getUser(id) {
  return state.users.find(user => user.id === id)
    || (state.currentUser?.id === id ? state.currentUser : null)
    || { id:"unknown", name:"Bilinmeyen kullanıcı", handle:"kullanici", avatar:avatars[0], real:true };
}

function getFeedVideos() {
  return state.uploadedVideos;
}

function setupAuth() {
  $$(".auth-tab").forEach(tab => tab.addEventListener("click", () => {
    state.authMode = tab.dataset.auth;
    $$(".auth-tab").forEach(t => t.classList.toggle("active", t === tab));
    $("#nameField").hidden = state.authMode !== "register";
    $("#authSubtitle").textContent = state.authMode === "register"
      ? "İlk adım, ilk videoya hoş geldin."
      : "Seni bekleyen anları keşfet.";
  }));
  $("#authForm").addEventListener("submit", event => {
    event.preventDefault();
    (async () => {
      const email = $("#email").value.trim();
      const password = $("#password").value;
      const name = $("#displayName").value.trim();
      $("#authError").textContent = "";
      try {
        const result = await api(`/api/auth/${state.authMode === "register" ? "register" : "login"}`, {
          method:"POST",
          body:JSON.stringify({ email, password, name })
        });
        state.currentUser = result.user;
        await enterApp();
      } catch (error) {
        $("#authError").textContent = error.message;
      }
    })();
  });
}

async function enterApp() {
  const data = await api("/api/me");
  state.currentUser = data.user;
  state.users = data.users;
  state.following = data.follows;
  state.friends = data.friends;
  state.uploadedVideos = data.videos;
  state.saved = Object.fromEntries(data.savedVideoIds.map(id => [id, true]));
  state.likes = Object.fromEntries(data.videos.filter(video => video.liked).map(video => [video.id, true]));
  $("#authScreen").style.display = "none";
  $("#app").hidden = false;
  updateProfileAvatar();
  updateCoins();
  renderFeed();
  renderFriends();
  renderMessages();
  renderSearch("");
  renderProfile();
  setupLiveChannel();
}

function avatarStyle(user) {
  return user.avatar?.startsWith("linear-gradient") ? `background:${user.avatar}` : `background-image:url('${user.avatar}')`;
}

function updateProfileAvatar() {
  if (!state.currentUser) return;
  const style = avatarStyle(state.currentUser);
  $("#profileAvatar").setAttribute("style", style);
  $("#mobileProfile").setAttribute("style", style);
}

function updateCoins() {
  $("#coinCount").textContent = formatNumber(state.coins);
}

function renderFeed() {
  const videos = getFeedVideos();
  if (!videos.length) {
    $("#feedPage").innerHTML = `
      <div class="feed-stage">
        <div class="empty-state">
          <h2>Henüz paylaşım yok</h2>
          <p>İlk video paylaşan sen ol.</p>
        </div>
      </div>`;
    return;
  }
  const index = Math.min(state.activeVideo, videos.length - 1);
  state.activeVideo = index;
  const video = videos[index];
  const user = getUser(video.userId);
  const liked = !!video.liked;
  const saved = !!video.saved;
  $("#feedPage").innerHTML = `
    <div class="feed-stage">
      <article class="video-card">
        ${state.liveStreams.length ? `
          <button class="feed-live-strip" data-open-live="${escapeHtml(state.liveStreams[0].userId)}">
            <span>● CANLI</span>
            <b>@${escapeHtml(state.liveStreams[0].handle)}</b>
          </button>` : ""}
        ${video.url ? `<video src="${video.url}" autoplay muted loop playsinline></video>` : `
          <div class="feed-fallback" style="background:linear-gradient(155deg,#19192b,${video.accent || "#432447"} 55%,#202238)">
            <div class="fallback-content"><b>ᵇ</b><span>B Media</span></div>
          </div>`}
        <div class="video-shade"></div>
        <div class="video-info">
          <strong>@${user.handle}</strong>
          <p>${escapeHtml(video.caption || "")}</p>
          ${video.audioName || video.originalSound ? `<p class="original-sound">♪ ${escapeHtml(video.audioName || video.originalSound || "Orijinal Ses")}</p>` : ""}
        </div>
        <div class="video-actions">
          <div class="action-item">
            <div class="action-author" style="${avatarStyle(user)}"></div>
            ${state.currentUser?.id !== user.id ? `<button class="action-btn follow" data-follow="${user.id}">${state.following.includes(user.id) ? "✓" : "+"}</button>` : ""}
          </div>
          <div class="action-item">
            <button class="action-btn ${liked ? "liked" : ""}" data-like="${video.id}" aria-label="Beğen">
              <svg viewBox="0 0 24 24"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8l1.1 1.1L12 21l7.8-7.5 1.1-1.1a5.5 5.5 0 0 0-.1-7.8z"/></svg>
            </button><span>${formatNumber((video.likes || 0) + (liked ? 1 : 0))}</span>
          </div>
          <div class="action-item">
            <button class="action-btn" data-comments="${video.id}" aria-label="Yorumlar">
              <svg viewBox="0 0 24 24"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.5 9.8 9.8 0 0 1-4-.9L3 20l1.3-4A8.2 8.2 0 0 1 3 11.5 8.5 8.5 0 0 1 12 3a8.5 8.5 0 0 1 9 8.5z"/></svg>
            </button><span>${formatNumber(video.comments || 0)}</span>
          </div>
          <div class="action-item">
            <button class="action-btn ${saved ? "saved" : ""}" data-save="${video.id}" aria-label="Kaydet">
              <svg viewBox="0 0 24 24"><path d="M6 3h12v18l-6-4-6 4z"/></svg>
            </button><span>${saved ? "Kaydedildi" : "Kaydet"}</span>
          </div>
          <div class="action-item">
            <button class="action-btn" data-share="${video.id}" aria-label="Paylaş">
              <svg viewBox="0 0 24 24"><path d="M22 2 9.5 14.5M22 2l-7 20-5.5-7.5L2 9z"/></svg>
            </button><span>Paylaş</span>
          </div>
        </div>
        <div class="feed-nav">
          <button data-feed-nav="-1" aria-label="Önceki">↑</button>
          <button data-feed-nav="1" aria-label="Sonraki">↓</button>
        </div>
      </article>
    </div>`;
  bindFeedActions();
}

function escapeHtml(value) {
  const div = document.createElement("div");
  div.textContent = value;
  return div.innerHTML;
}

function bindFeedActions() {
  $$("[data-open-live]").forEach(button => button.addEventListener("click", () => {
    openPage("live");
  }));
  $$("[data-like]").forEach(btn => btn.addEventListener("click", async () => {
    try {
      await api(`/api/videos/${btn.dataset.like}/like`, { method:"POST", body:"{}" });
      await enterApp();
    } catch (error) { toast(error.message); }
  }));
  $$("[data-save]").forEach(btn => btn.addEventListener("click", async () => {
    try {
      const { saved } = await api(`/api/videos/${btn.dataset.save}/save`, { method:"POST", body:"{}" });
      toast(saved ? "Videoya kaydedildi." : "Kayıt kaldırıldı.");
      await enterApp();
    } catch (error) { toast(error.message); }
  }));
  $$("[data-share]").forEach(btn => btn.addEventListener("click", async () => {
    try {
      if (navigator.share) await navigator.share({ title:"B Media Video", text:"Bu videoyu izlemelisin", url:location.href });
      else await navigator.clipboard.writeText(location.href);
      toast("Video paylaşılmaya hazır.");
    } catch (_) {}
  }));
  $$("[data-comments]").forEach(btn => btn.addEventListener("click", () => openComments(btn.dataset.comments)));
  $$("[data-follow]").forEach(btn => btn.addEventListener("click", async () => {
    try {
      const result = await api(`/api/users/${btn.dataset.follow}/follow`, { method:"POST", body:"{}" });
      toast(result.friend ? "Yeni arkadaşınız oldu!" : result.following ? "Takip edilmeye başlandı." : "Takip bırakıldı.");
      await enterApp();
    } catch (error) { toast(error.message); }
  }));
  $$("[data-feed-nav]").forEach(btn => btn.addEventListener("click", () => {
    const change = Number(btn.dataset.feedNav);
    state.activeVideo = (state.activeVideo + change + getFeedVideos().length) % getFeedVideos().length;
    renderFeed();
  }));
}

async function openComments(videoId) {
  $("#commentsModal").hidden = false;
  $("#commentsModal").dataset.video = videoId;
  try {
    const data = await api(`/api/videos/${videoId}/comments`);
    renderComments(data.comments);
  } catch (error) {
    $("#commentsList").innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`;
  }
  $("#commentInput").focus();
}

function renderComments(comments) {
  $("#commentsList").innerHTML = comments.length ? comments.map(comment => `
    <div class="comment">
      <div class="comment-avatar"></div>
      <div><b>@${escapeHtml(comment.user?.handle || "kullanıcı")}</b><p>${escapeHtml(comment.text)}</p></div>
    </div>`).join("") : `<div class="empty-state">İlk yorumu sen bırak.</div>`;
}

function setupComments() {
  $("#commentForm").addEventListener("submit", async event => {
    event.preventDefault();
    const input = $("#commentInput");
    const text = input.value.trim();
    if (!text) return;
    const videoId = $("#commentsModal").dataset.video;
    try {
      await api(`/api/videos/${videoId}/comments`, { method:"POST", body:JSON.stringify({ text }) });
      input.value = "";
      const data = await api(`/api/videos/${videoId}/comments`);
      renderComments(data.comments);
      await enterApp();
    } catch (error) { toast(error.message); }
  });
}

function renderSearch(query = "") {
  const needle = query.toLowerCase().trim();
  const matchedUsers = needle ? state.users.filter(user =>
    `${user.name} ${user.handle}`.toLowerCase().includes(needle) && user.real
  ) : [];
  const videos = getFeedVideos();
  const matchedVideos = videos.filter(video => {
    const user = getUser(video.userId);
    return !needle || `${video.caption} ${user.name} ${user.handle}`.toLowerCase().includes(needle);
  });
  $("#searchResults").innerHTML = matchedUsers.length ? matchedUsers.map(user => `
    <div class="result-card" style="${avatarStyle(user)}" data-user="${user.id}">
      <strong>@${escapeHtml(user.handle)}</strong>
    </div>`).join("") : matchedVideos.length ? matchedVideos.map(video => {
      const user = getUser(video.userId);
      return `<article class="result-card" data-video="${video.id}">
        ${video.url ? `<video src="${video.url}" muted></video>` : ""}
        <strong>@${escapeHtml(user.handle)}</strong>
      </article>`;
    }).join("") : `<div class="empty-state">Sonuç bulunamadı.</div>`;
  $$("[data-video]").forEach(card => card.addEventListener("click", () => {
    const idx = getFeedVideos().findIndex(video => video.id === card.dataset.video);
    if (idx >= 0) {
      state.activeVideo = idx;
      openPage("feed");
      renderFeed();
    }
  }));
}

function renderFriends() {
  const users = state.users.filter(user => user.real && user.id !== state.currentUser?.id);
  $("#friendList").innerHTML = users.length ? users.map(user => {
    const following = state.following.includes(user.id);
    const friend = state.friends.includes(user.id);
    return `<div class="user-card">
      <div class="avatar" style="${avatarStyle(user)}"></div>
      <div class="info"><strong>${escapeHtml(user.name)}</strong><span>${friend ? "Arkadaş" : following ? "Takiptesiniz" : "@"+escapeHtml(user.handle)}</span></div>
      <button class="follow-btn ${following ? "following" : ""}" data-friend-follow="${user.id}">${following ? "Takiptesin" : "Takip Et"}</button>
    </div>`;
  }).join("") : `<div class="empty-state">Henüz başka kayıtlı kullanıcı yok.</div>`;
  $$("[data-friend-follow]").forEach(btn => btn.addEventListener("click", async () => {
    try {
      const result = await api(`/api/users/${btn.dataset.friendFollow}/follow`, { method:"POST", body:"{}" });
      toast(result.friend ? "Arkadaş olarak eklendi." : result.following ? "Takip edilmeye başlandı." : "Takip bırakıldı.");
      await enterApp();
      openPage("friends");
    } catch (error) { toast(error.message); }
  }));
}

function chatKey(userA, userB) {
  return [userA, userB].sort().join(":");
}

function localDayKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getChatStreak(messages, userA, userB) {
  const activeDays = new Map();
  messages.forEach(message => {
    if (!activeDays.has(message.day)) activeDays.set(message.day, new Set());
    activeDays.get(message.day).add(message.senderId);
  });
  const days = [...activeDays.entries()]
    .filter(([, senders]) => senders.has(userA) && senders.has(userB))
    .map(([day]) => day)
    .sort()
    .reverse();
  if (!days.length) return 0;
  const today = new Date();
  const todayKey = localDayKey(today);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = localDayKey(yesterday);
  if (days[0] !== todayKey && days[0] !== yesterdayKey) return 0;

  let streak = 1;
  let cursor = new Date(`${days[0]}T12:00:00`);
  for (const day of days.slice(1)) {
    cursor.setDate(cursor.getDate() - 1);
    if (localDayKey(cursor) !== day) break;
    streak++;
  }
  return streak;
}

function renderMessages() {
  const contacts = state.users.filter(user => user.real && user.id !== state.currentUser?.id);
  const activeContact = contacts.find(user => user.id === activeChatUserId);
  $("#conversationList").innerHTML = contacts.length ? contacts.map(user => {
    const messages = state.chats[chatKey(state.currentUser.id, user.id)] || [];
    const latest = messages[messages.length - 1];
    return `<button class="conversation-item ${user.id === activeChatUserId ? "selected" : ""}" data-chat-user="${escapeHtml(user.id)}">
      <span class="conversation-avatar" style="${avatarStyle(user)}"></span>
      <span class="conversation-copy">
        <strong>${escapeHtml(user.name)}</strong>
        <small>${latest ? escapeHtml(latest.kind === "sticker" ? latest.content : latest.content) : "@"+escapeHtml(user.handle)}</small>
      </span>
      ${getChatStreak(messages, state.currentUser.id, user.id) >= 3 ? `<span class="streak-mini">🔥 ${getChatStreak(messages, state.currentUser.id, user.id)}</span>` : ""}
    </button>`;
  }).join("") : `<div class="chat-empty">Henüz başka kayıtlı kullanıcı yok. Gerçek kullanıcı kayıt oldukça burada görünür.</div>`;
  $$("[data-chat-user]").forEach(button => button.addEventListener("click", () => {
    activeChatUserId = button.dataset.chatUser;
    renderMessages();
  }));
  if (!activeContact) {
    $("#chatPanel").innerHTML = `<div class="chat-empty">Sohbet etmek için kayıtlı bir kullanıcı seç.</div>`;
    return;
  }

  const key = chatKey(state.currentUser.id, activeContact.id);
  const messages = state.chats[key] || [];
  const streak = getChatStreak(messages, state.currentUser.id, activeContact.id);
  $("#chatPanel").innerHTML = `
    <header class="chat-header">
      <span class="conversation-avatar" style="${avatarStyle(activeContact)}"></span>
      <div><strong>${escapeHtml(activeContact.name)}</strong><small>@${escapeHtml(activeContact.handle)}</small></div>
      <span class="streak-badge ${streak >= 3 ? "started" : ""}">🔥 ${streak >= 3 ? `${streak} günlük seri` : "Seri için 3 gün konuşun"}</span>
    </header>
    <div id="chatMessages" class="chat-messages">
      ${messages.length ? messages.map(message => `
        <div class="chat-message ${message.senderId === state.currentUser.id ? "mine" : ""} ${message.kind === "sticker" ? "sticker-message" : ""}">
          ${message.kind === "sticker" ? `<span class="sticker-art">${escapeHtml(message.content)}</span>` : `<span>${escapeHtml(message.content)}</span>`}
          <time>${new Date(message.timestamp).toLocaleTimeString("tr-TR", { hour:"2-digit", minute:"2-digit" })}</time>
        </div>`).join("") : `<div class="chat-empty">Henüz mesaj yok. Selam ver! 👋</div>`}
    </div>
    <div class="sticker-tray" aria-label="Sticker gönder">
      <button type="button" data-sticker="👉" aria-label="Dürt">👉 Dürt</button>
      <button type="button" data-sticker="👋" aria-label="Selam">👋</button>
      <button type="button" data-sticker="💛" aria-label="Kalp">💛</button>
      <button type="button" data-sticker="😂" aria-label="Gül">😂</button>
      <button type="button" data-sticker="✨" aria-label="Parıltı">✨</button>
    </div>
    <form id="messageForm" class="message-form">
      <input id="messageInput" maxlength="1000" placeholder="Mesaj yaz..." autocomplete="off" />
      <button type="submit">Gönder</button>
    </form>`;

  const messageBox = $("#chatMessages");
  messageBox.scrollTop = messageBox.scrollHeight;
  $("#messageForm").addEventListener("submit", event => {
    event.preventDefault();
    const input = $("#messageInput");
    const content = input.value.trim();
    if (content) sendChatMessage(activeContact.id, content, "text");
  });
  $$("[data-sticker]").forEach(button => button.addEventListener("click", () => {
    const sticker = button.dataset.sticker;
    sendChatMessage(activeContact.id, sticker, "sticker");
    if (sticker === "👉") toast(`${activeContact.name} dürtüldü!`);
  }));
}

function sendChatMessage(recipientId, content, kind) {
  const key = chatKey(state.currentUser.id, recipientId);
  state.chats[key] ||= [];
  state.chats[key].push({
    id:`m${Date.now()}-${Math.random().toString(36).slice(2,8)}`,
    senderId:state.currentUser.id,
    content,
    kind,
    timestamp:new Date().toISOString(),
    day:localDayKey()
  });
  saveStore();
  renderMessages();
}

function renderProfile() {
  if (!state.currentUser) return;
  const user = state.currentUser;
  const uploadedCount = state.uploadedVideos.filter(video => video.userId === user.id).length;
  $("#profileContent").innerHTML = `
    <div class="profile-head">
      <div class="profile-big" style="${avatarStyle(user)}"></div>
      <div class="profile-info">
        <h2>${escapeHtml(user.name)}</h2>
        <p>@${escapeHtml(user.handle)}</p>
        <div class="stats">
          <div><strong>${followingCount()}</strong><span>Takip</span></div>
          <div><strong>${state.friends.length}</strong><span>Arkadaş</span></div>
          <div><strong>${uploadedCount}</strong><span>Video</span></div>
        </div>
      </div>
      <button class="logout-btn" id="logoutButton">Çıkış Yap</button>
    </div>
    ${user.role === "producer" ? `
      <div class="admin-panel">
        <h3>Yapımcı paneli · İzlenmeleri yönet</h3>
        <div id="producerVideoList" class="producer-video-list">Gönderiler yükleniyor...</div>
      </div>` : ""}
  `;
  $("#logoutButton").addEventListener("click", async () => {
    try { await api("/api/auth/logout", { method:"POST", body:"{}" }); }
    finally { state.currentUser = null; location.reload(); }
  });
  if (user.role === "producer") renderProducerVideos();
}

async function renderProducerVideos() {
  const list = $("#producerVideoList");
  if (!list) return;
  try {
    const data = await api("/api/producer/videos");
    list.innerHTML = data.videos.length ? data.videos.map(video => `
      <form class="producer-video-row" data-producer-video="${video.id}">
        <div class="producer-video-title">
          <strong>${escapeHtml(video.author?.handle ? `@${video.author.handle}` : "Kullanıcı")} · ${escapeHtml(video.caption || "Gönderi")}</strong>
          <span>${new Date(video.createdAt).toLocaleDateString("tr-TR")}</span>
        </div>
        <label>İzlenme<input name="views" type="number" min="0" value="${video.views}" /></label>
        <label>Gün<input name="goalDays" type="number" min="1" max="365" value="${video.goalDays}" /></label>
        <label>Hedef<input name="goalViews" type="number" min="1" value="${video.goalViews}" /></label>
        <button type="submit">Kaydet</button>
      </form>`).join("") : `<div class="empty-state">Yönetilecek gönderi yok.</div>`;
    $$("[data-producer-video]").forEach(form => form.addEventListener("submit", async event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      try {
        await api(`/api/producer/videos/${form.dataset.producerVideo}`, {
          method:"PATCH",
          body:JSON.stringify({
            views:Number(values.views),
            goalDays:Number(values.goalDays),
            goalViews:Number(values.goalViews)
          })
        });
        toast("Gönderi izlenme bilgileri güncellendi.");
        await enterApp();
        openPage("profile");
      } catch (error) { toast(error.message); }
    }));
  } catch (error) {
    list.textContent = error.message;
  }
}

function followingCount() {
  return state.following.length;
}

async function startPaytrPurchase(coins) {
  const frame = $("#paymentFrame");
  frame.hidden = false;
  frame.innerHTML = `<p class="muted">PayTR ödeme ekranı hazırlanıyor...</p>`;
  try {
    const response = await fetch("/api/paytr/create", {
      method:"POST",
      headers:{ "Content-Type":"application/json" },
      body:JSON.stringify({
        coins,
        email:state.currentUser?.email || "",
        name:state.currentUser?.name || "B Media Kullanıcısı"
      })
    });
    const data = await response.json();
    if (!response.ok) {
      frame.innerHTML = `<p class="muted">${escapeHtml(data.message || "Ödeme hizmeti şu anda yapılandırılmamış.")}</p>`;
      toast("PayTR bilgileri sunucu ortamında eksik.");
      return;
    }
    frame.innerHTML = `<iframe title="PayTR güvenli ödeme" src="https://www.paytr.com/odeme/guvenli/${encodeURIComponent(data.token)}" allow="payment"></iframe>`;
    pollPaytrPayment(data.merchantOid, coins);
  } catch (_) {
    frame.innerHTML = `<p class="muted">Ödeme sunucusuna bağlanılamadı.</p>`;
  }
}

async function pollPaytrPayment(merchantOid, coins) {
  for (let attempt = 0; attempt < 60; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    try {
      const response = await fetch(`/api/paytr/status/${encodeURIComponent(merchantOid)}`);
      const data = await response.json();
      if (data.paid) {
        state.coins += coins;
        saveStore();
        updateCoins();
        $("#coinsModal").hidden = true;
        $("#paymentFrame").hidden = true;
        toast(`${coins} jeton hesabına eklendi.`);
        return;
      }
    } catch (_) {}
  }
}

function openPage(page) {
  $$(".page").forEach(section => section.classList.remove("active"));
  $$(".nav-btn").forEach(button => button.classList.toggle("active", button.dataset.page === page));
  const section = $(`#${page}Page`);
  if (section) section.classList.add("active");
  if (page === "profile") renderProfile();
  if (page === "messages") renderMessages();
  if (page === "live") renderLive();
}

function setupNavigation() {
  $$("[data-page]").forEach(button => button.addEventListener("click", () => openPage(button.dataset.page)));
  $("#searchInput").addEventListener("input", event => renderSearch(event.target.value));
  $("#buyCoins").addEventListener("click", () => $("#coinsModal").hidden = false);
  $$("[data-coins]").forEach(button => button.addEventListener("click", () => {
    const coins = Number(button.dataset.coins);
    startPaytrPurchase(coins);
  }));
  $$("[data-action='upload']").forEach(button => button.addEventListener("click", () => $("#videoModal").hidden = false));
  $$("[data-live-action]").forEach(button => button.addEventListener("click", () => {
    if (button.dataset.liveAction === "watch") {
      renderLive();
      toast("Canlı yayınlar listesi açıldı.");
    } else startLive();
  }));
}

function setupModals() {
  $$(".modal-close").forEach(button => button.addEventListener("click", () => {
    const modal = button.closest(".modal");
    if (modal) modal.hidden = true;
  }));
  $$(".modal-backdrop").forEach(backdrop => backdrop.addEventListener("click", () => backdrop.parentElement.hidden = true));
  $("#videoFile").addEventListener("change", event => {
    $("#publishVideo").disabled = !event.target.files?.length;
    pendingRecordedVideo = null;
  });
  $("#audioFile").addEventListener("change", event => {
    const file = event.target.files[0];
    if (!file) {
      $("#audioPreview").hidden = true;
      return;
    }
    $("#audioPreview").hidden = false;
    $("#selectedAudio").src = URL.createObjectURL(file);
  });
  $$("[data-video-source]").forEach(button => button.addEventListener("click", async () => {
    $$("[data-video-source]").forEach(item => item.classList.toggle("active", item === button));
    const camera = button.dataset.videoSource === "camera";
    $("#fileVideoPane").hidden = camera;
    $("#cameraVideoPane").hidden = !camera;
    $("#publishVideo").disabled = true;
    if (camera) await openCameraRecorder();
    else stopCameraRecorder();
  }));
  $("#startRecording").addEventListener("click", startCameraRecording);
  $("#stopRecording").addEventListener("click", stopCameraRecording);
  $("#publishVideo").addEventListener("click", () => {
    const file = $("#videoFile").files[0];
    const audioFile = $("#audioFile").files[0];
    if (pendingRecordedVideo) {
      publishVideoBlob(pendingRecordedVideo, audioFile);
    } else if (file) {
      publishVideoBlob(file, audioFile);
    }
  });
}

async function openCameraRecorder() {
  if (!navigator.mediaDevices?.getUserMedia) {
    toast("Bu tarayıcı kamera kaydı desteklemiyor.");
    return;
  }
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video:{ facingMode:"user", width:{ ideal:1080 }, height:{ ideal:1920 } },
      audio:true
    });
    $("#cameraPreview").srcObject = cameraStream;
  } catch (_) {
    toast("Kamera izni verilmedi.");
  }
}

function stopCameraRecorder() {
  mediaRecorder?.stop();
  cameraStream?.getTracks().forEach(track => track.stop());
  cameraStream = null;
  $("#cameraPreview").srcObject = null;
}

function startCameraRecording() {
  if (!cameraStream) {
    toast("Önce kameraya izin ver.");
    return;
  }
  recordedChunks = [];
  const options = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
    ? { mimeType:"video/webm;codecs=vp9" }
    : undefined;
  mediaRecorder = new MediaRecorder(cameraStream, options);
  mediaRecorder.addEventListener("dataavailable", event => {
    if (event.data.size) recordedChunks.push(event.data);
  });
  mediaRecorder.addEventListener("stop", () => {
    const blob = new Blob(recordedChunks, { type:mediaRecorder.mimeType || "video/webm" });
    pendingRecordedVideo = blob;
    $("#cameraPreview").srcObject = null;
    $("#cameraPreview").src = URL.createObjectURL(blob);
    $("#cameraPreview").controls = true;
    $("#publishVideo").disabled = false;
  });
  mediaRecorder.start();
  $("#startRecording").disabled = true;
  $("#stopRecording").disabled = false;
  toast("Kayıt başladı.");
}

function stopCameraRecording() {
  if (mediaRecorder?.state === "recording") mediaRecorder.stop();
  $("#startRecording").disabled = false;
  $("#stopRecording").disabled = true;
  stopCameraRecorder();
  $("#cameraPreview").controls = true;
}

async function publishVideoBlob(source, audioFile) {
  try {
    const blob = source instanceof Blob ? source : await fetch(source).then(response => response.blob());
    const metadata = {
      caption:$("#videoCaption").value.trim(),
      audioName:audioFile?.name || ""
    };
    if (typeof __VERCEL__ !== "undefined" && __VERCEL__) {
      const { upload } = await import("@vercel/blob/client");
      const extension = ({
        "video/mp4":".mp4",
        "video/webm":".webm",
        "video/quicktime":".mov",
        "video/ogg":".ogv"
      })[blob.type.split(";")[0]];
      if (!extension) throw new Error("MP4, WebM, MOV veya OGV video yükleyin.");
      await upload(`videos/${crypto.randomUUID()}${extension}`, blob, {
        access:"public",
        handleUploadUrl:"/api/videos/upload-token",
        clientPayload:JSON.stringify(metadata),
        contentType:blob.type.split(";")[0],
        multipart:true
      });
    } else {
      const query = new URLSearchParams(metadata);
      await api(`/api/videos?${query}`, {
        method:"POST",
        headers:{ "Content-Type":blob.type || "video/webm" },
        body:blob
      });
    }
    pendingRecordedVideo = null;
    cameraStream?.getTracks().forEach(track => track.stop());
    cameraStream = null;
    $("#videoModal").hidden = true;
    $("#videoFile").value = "";
    $("#audioFile").value = "";
    $("#audioPreview").hidden = true;
    $("#videoCaption").value = "";
    $("#publishVideo").disabled = true;
    state.activeVideo = 0;
    await enterApp();
    openPage("feed");
    toast("Video tüm kullanıcılara yayımlandı.");
  } catch (error) {
    toast(error.message);
  }
}

function renderLive() {
  $("#liveStreams").innerHTML = state.liveStreams.length ? state.liveStreams.map(stream => `
    <article class="stream-card" data-stream="${escapeHtml(stream.userId)}">
      ${stream.preview ? `<video class="live-preview" src="${stream.preview}" autoplay muted playsinline></video>` : ""}
      <span class="live-badge">● CANLI</span>
      <strong>@${escapeHtml(stream.handle)}</strong>
    </article>`).join("") : `<div class="empty-state">Şu anda canlı yayın yok.</div>`;
  $$(".stream-card").forEach(card => card.addEventListener("click", () => openLiveStream(card.dataset.stream)));
}

function openLiveStream(userId) {
  const user = getUser(userId);
  const stream = state.liveStreams.find(item => item.userId === userId);
  $("#liveStreams").innerHTML = `
    <article class="stream-card" style="grid-column:1/-1;height:420px">
      ${stream?.stream ? `<video id="liveViewer" class="live-preview" autoplay playsinline></video>` : ""}
      <span class="live-badge">● CANLI</span>
      <strong style="left:16px;bottom:64px">@${escapeHtml(user.handle)}</strong>
      <div class="gift-bar">
        <button data-gift="10" data-name="Kalp">♥ 10</button>
        <button data-gift="50" data-name="Yıldız">⭐ 50</button>
        <button data-gift="100" data-name="Taç">♛ 100</button>
        <button data-gift="250" data-name="Elmas">💎 250</button>
        <button data-gift="500" data-name="Roket">🚀 500</button>
        <button data-gift="1000" data-name="Kale">🏰 1000</button>
        <button data-gift="2500" data-name="Ejderha">🐉 2500</button>
        <button data-gift="5000" data-name="Taht">👑 5000</button>
      </div>
    </article>`;
  if (stream?.stream) $("#liveViewer").srcObject = stream.stream;
  $$("[data-gift]").forEach(button => button.addEventListener("click", () => sendGift(
    Number(button.dataset.gift),
    button.dataset.name
  )));
}

function sendGift(cost, name) {
  if (state.coins < cost) {
    toast("Yeterli jeton yok. Jeton satın al.");
    $("#coinsModal").hidden = false;
    return;
  }
  state.coins -= cost;
  saveStore();
  updateCoins();
  toast(`${name} hediyesi gönderildi.`);
  if (cost >= 500) {
    const fx = document.createElement("div");
    fx.className = "gift-fx";
    fx.textContent = cost >= 1000 ? "🏰" : "🚀";
    document.body.appendChild(fx);
    setTimeout(() => fx.remove(), 1800);
  }
}

function startLive() {
  $("#liveStreams").innerHTML = `
    <article class="stream-card" style="grid-column:1/-1;height:420px;background:linear-gradient(145deg,#282841,#42182f)">
      <span class="live-badge">YAYIN KAYNAĞI</span>
      <strong style="left:16px;bottom:130px">@${escapeHtml(state.currentUser.handle)}</strong>
      <div class="live-source-actions" style="position:absolute;z-index:5;left:16px;right:16px;bottom:16px">
        <button id="startCameraLive">📷 Kamera</button>
        <button id="startScreenLive">🖥️ Ekran</button>
        <button id="cancelLive">İptal</button>
      </div>
    </article>`;
  $("#startCameraLive").addEventListener("click", () => beginLive("camera"));
  $("#startScreenLive").addEventListener("click", () => beginLive("screen"));
  $("#cancelLive").addEventListener("click", renderLive);
}

async function beginLive(source) {
  if (!navigator.mediaDevices) {
    toast("Bu tarayıcı canlı yayın desteği sunmuyor.");
    return;
  }
  try {
    localLiveStream = source === "screen"
      ? await navigator.mediaDevices.getDisplayMedia({ video:true, audio:true })
      : await navigator.mediaDevices.getUserMedia({ video:{ facingMode:"user" }, audio:true });
    $("#liveStreams").innerHTML = `
      <article class="stream-card" style="grid-column:1/-1;height:420px">
        <video id="livePreview" class="live-preview" autoplay muted playsinline></video>
        <span class="live-badge">● YAYINDASIN</span>
        <strong style="left:16px;bottom:64px">@${escapeHtml(state.currentUser.handle)}</strong>
        <div class="gift-bar"><button id="endLive">Yayını Bitir</button></div>
      </article>`;
    $("#livePreview").srcObject = localLiveStream;
    const ownEntry = {
      userId:state.currentUser.id,
      handle:state.currentUser.handle,
      stream:localLiveStream,
      preview:null
    };
    state.liveStreams = [ownEntry, ...state.liveStreams.filter(stream => stream.userId !== state.currentUser.id)];
    setupLiveChannel();
    liveChannel?.postMessage({
      type:"live-present",
      userId:state.currentUser.id,
      handle:state.currentUser.handle
    });
    $("#endLive").addEventListener("click", endLive);
  } catch (error) {
    toast(error.name === "NotAllowedError" ? "Kamera veya ekran izni verilmedi." : "Yayın kaynağı açılamadı.");
  }
}

function endLive() {
  localLiveStream?.getTracks().forEach(track => track.stop());
  localLiveStream = null;
  liveChannel?.postMessage({ type:"live-end", userId:state.currentUser.id });
  livePeers.forEach(peer => peer.close());
  livePeers.clear();
  state.liveStreams = state.liveStreams.filter(stream => stream.userId !== state.currentUser.id);
  toast("Canlı yayın bitirildi.");
  renderLive();
}

function setupLiveChannel() {
  if (!("BroadcastChannel" in window)) return;
  if (!liveChannel) liveChannel = new BroadcastChannel("bibak-live");
  liveChannel.onmessage = async event => {
    const message = event.data;
    if (message.type === "live-present") {
      if (message.userId === state.currentUser?.id) return;
      if (!state.liveStreams.some(stream => stream.userId === message.userId)) {
        state.liveStreams.push({ userId:message.userId, handle:message.handle, stream:null });
        renderLive();
      }
      liveChannel?.postMessage({ type:"live-request", viewerId:state.currentUser.id, hostId:message.userId });
    }
    if (message.type === "live-end") {
      state.liveStreams = state.liveStreams.filter(stream => stream.userId !== message.userId);
      renderLive();
    }
    if (message.type === "live-request" && localLiveStream && message.hostId === state.currentUser?.id) {
      const peer = createPeer(message.viewerId);
      localLiveStream.getTracks().forEach(track => peer.addTrack(track, localLiveStream));
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      liveChannel.postMessage({ type:"live-offer", hostId:state.currentUser.id, viewerId:message.viewerId, description:peer.localDescription });
    }
    if (message.type === "live-offer" && message.viewerId === state.currentUser?.id) {
      const peer = createPeer(message.hostId);
      peer.ontrack = event => {
        const stream = event.streams[0];
        const entry = state.liveStreams.find(item => item.userId === message.hostId);
        if (entry) entry.stream = stream;
        if ($("#liveViewer")) $("#liveViewer").srcObject = stream;
      };
      await peer.setRemoteDescription(message.description);
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      liveChannel.postMessage({ type:"live-answer", hostId:message.hostId, viewerId:state.currentUser.id, description:peer.localDescription });
    }
    if (message.type === "live-answer" && localLiveStream && message.hostId === state.currentUser?.id) {
      const peer = livePeers.get(message.viewerId);
      if (peer) await peer.setRemoteDescription(message.description);
    }
    if (message.type === "live-ice") {
      const peerId = message.viewerId === state.currentUser?.id ? message.hostId : message.viewerId;
      livePeers.get(peerId)?.addIceCandidate(message.candidate);
    }
  };
}

function createPeer(peerId) {
  let peer = livePeers.get(peerId);
  if (peer) return peer;
  peer = new RTCPeerConnection({
    iceServers:[{ urls:"stun:stun.l.google.com:19302" }]
  });
  peer.onicecandidate = event => {
    if (event.candidate) liveChannel?.postMessage({
      type:"live-ice",
      hostId:state.currentUser.id,
      viewerId:peerId,
      candidate:event.candidate
    });
  };
  livePeers.set(peerId, peer);
  return peer;
}

loadStore();
setupAuth();
setupComments();
setupNavigation();
setupModals();

fetch("/api/me", { credentials:"same-origin" })
  .then(response => response.ok ? enterApp() : null)
  .catch(() => {
    $("#authError").textContent = "Sunucu bağlantısı kurulamadı. Yenileyip tekrar deneyin.";
  });

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  });
}
