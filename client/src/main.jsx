import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';
import './styles.css';

const SERVER = window.location.origin;
const rooms = ['Umum', 'Tim Desain', 'Acak'];

function App() {
  const [username, setUsername] = useState(localStorage.getItem('nusa-name') || '');
  const [joined, setJoined] = useState(false);
  const [room, setRoom] = useState('Umum');
  const [messages, setMessages] = useState([]);
  const [users, setUsers] = useState([]);
  const [text, setText] = useState('');
  const [typing, setTyping] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [incomingCall, setIncomingCall] = useState(null);
  const [calling, setCalling] = useState(false);
  const [privatePartner, setPrivatePartner] = useState(null);
  const [privateMessages, setPrivateMessages] = useState({});
  const [privateTyping, setPrivateTyping] = useState(false);
  const [adminPassword, setAdminPassword] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [currentUserId, setCurrentUserId] = useState('');
  const [adminData, setAdminData] = useState(null);
  const [loginError, setLoginError] = useState('');
  const [conversationSearch, setConversationSearch] = useState('');
  const [conversationFilter, setConversationFilter] = useState('Semua');
  const socket = useRef(null);
  const peer = useRef(null);
  const localVideo = useRef(null);
  const remoteVideo = useRef(null);
  const bottom = useRef(null);
  const privatePartnerRef = useRef(null);

  useEffect(() => {
    if (!joined) return;
    const connection = io(SERVER);
    socket.current = connection;
    connection.emit('join', { username, room, password: adminPassword });
    connection.on('room-history', setMessages);
    connection.on('message', (message) => setMessages((items) => [...items, message]));
    connection.on('users', setUsers);
    connection.on('system-message', (message) => setMessages((items) => [...items, { id: crypto.randomUUID(), system: true, text: message }]));
    connection.on('typing', ({ username: name, isTyping }) => {
      setTyping((items) => isTyping ? [...new Set([...items, name])] : items.filter((item) => item !== name));
    });
    connection.on('call-offer', async ({ from, fromName, description }) => {
      setIncomingCall({ from, fromName, description });
    });
    connection.on('call-answer', async ({ description }) => {
      if (peer.current) await peer.current.setRemoteDescription(description);
    });
    connection.on('ice-candidate', async ({ candidate }) => {
      if (peer.current && candidate) await peer.current.addIceCandidate(candidate);
    });
    connection.on('private-history', ({ key, messages: history }) => {
      setPrivateMessages((items) => ({ ...items, [key]: history }));
    });
    connection.on('private-message', (message) => {
      const partnerId = message.fromId === connection.id ? message.toId : message.fromId;
      const key = [connection.id, partnerId].sort().join(':');
      setPrivateMessages((items) => ({ ...items, [key]: [...(items[key] || []), message] }));
    });
    connection.on('private-typing', ({ fromId, isTyping }) => {
      if (privatePartnerRef.current?.id === fromId) setPrivateTyping(Boolean(isTyping));
    });
    connection.on('admin-data', setAdminData);
    connection.on('join-result', ({ ok, error, userId, isAdmin: admin }) => {
      if (!ok) {
        setLoginError(error || 'Nama pengguna atau kata sandi salah.');
        setJoined(false);
        connection.disconnect();
        return;
      }
      setLoginError('');
      setCurrentUserId(userId);
      setIsAdmin(Boolean(admin));
    });
    return () => connection.disconnect();
  }, [joined, room]);

  useEffect(() => { privatePartnerRef.current = privatePartner; }, [privatePartner]);

  const enterRoom = (event) => {
    event.preventDefault();
    if (!username.trim() || adminPassword.length < 6) {
      setLoginError('Masukkan nama pengguna dan kata sandi minimal 6 karakter.');
      return;
    }
    localStorage.setItem('nusa-name', username.trim());
    setLoginError('');
    setJoined(true);
  };

  const changeRoom = (nextRoom) => {
    socket.current?.disconnect();
    setMessages([]);
    setRoom(nextRoom);
    setJoined(false);
    setTimeout(() => setJoined(true), 0);
  };

  const submitMessage = (event) => {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    socket.current?.emit('send-message', { text: value });
    socket.current?.emit('typing', false);
    setText('');
  };

  const handleTyping = (value) => {
    setText(value);
    socket.current?.emit('typing', Boolean(value));
  };

  const uploadFile = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true);
    const form = new FormData();
    form.append('file', file);
    const response = await fetch(`${SERVER}/api/upload`, { method: 'POST', body: form });
    const attachment = await response.json();
    if (privatePartner) {
      socket.current?.emit('send-private-message', { to: privatePartner.id, attachment });
    } else {
      socket.current?.emit('send-message', { attachment });
    }
    setUploading(false);
    event.target.value = '';
  };

  const createPeer = () => {
    const rtc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    rtc.onicecandidate = ({ candidate }) => socket.current?.emit('ice-candidate', { to: rtc.remoteId, candidate });
    rtc.ontrack = (event) => { if (remoteVideo.current) remoteVideo.current.srcObject = event.streams[0]; };
    peer.current = rtc;
    return rtc;
  };

  const startCall = async (target) => {
    if (!target) return;
    setCalling(true);
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    if (localVideo.current) localVideo.current.srcObject = stream;
    const rtc = createPeer();
    rtc.remoteId = target.id;
    stream.getTracks().forEach((track) => rtc.addTrack(track, stream));
    const description = await rtc.createOffer();
    await rtc.setLocalDescription(description);
    socket.current.emit('call-offer', { to: target.id, description });
  };

  const acceptCall = async () => {
    if (!incomingCall) return;
    const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    if (localVideo.current) localVideo.current.srcObject = stream;
    const rtc = createPeer();
    rtc.remoteId = incomingCall.from;
    stream.getTracks().forEach((track) => rtc.addTrack(track, stream));
    await rtc.setRemoteDescription(incomingCall.description);
    const description = await rtc.createAnswer();
    await rtc.setLocalDescription(description);
    socket.current.emit('call-answer', { to: incomingCall.from, description });
    setIncomingCall(null);
  };

  const endCall = () => {
    peer.current?.getSenders().forEach((sender) => sender.track?.stop());
    peer.current?.close();
    peer.current = null;
    setCalling(false);
    setIncomingCall(null);
  };

  const openPrivateChat = (partner) => {
    setPrivatePartner(partner);
    socket.current?.emit('open-private-chat', { to: partner.id });
  };

  const privateKeyFor = (partnerId) => {
    if (!socket.current) return '';
    return [socket.current.id, partnerId].sort().join(':');
  };

  const submitPrivateMessage = (event) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || !privatePartner) return;
    socket.current?.emit('send-private-message', { to: privatePartner.id, text: value });
    socket.current?.emit('private-typing', { to: privatePartner.id, isTyping: false });
    setText('');
  };

  const handlePrivateTyping = (value) => {
    setText(value);
    if (privatePartner) socket.current?.emit('private-typing', { to: privatePartner.id, isTyping: Boolean(value) });
  };

  const openPrivateChatFromMessage = (message) => {
    if (!message?.username || message.username === username) return;
    const partner = users.find((item) => item.id === message.senderId)
      || users.find((item) => item.username.trim().toLowerCase() === message.username.trim().toLowerCase());
    if (partner) openPrivateChat(partner);
  };

  const getConversationPreview = (partner) => {
    const key = privateKeyFor(partner.id);
    const history = privateMessages[key] || [];
    const last = history.at(-1);
    if (!last) return { text: 'Obrolan pribadi', time: '' };
    const time = new Date(last.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
    return { text: last.text || '📎 Lampiran', time };
  };

  const filteredUsers = users
    .filter((item) => item.username !== username)
    .filter((item) => item.username.toLowerCase().includes(conversationSearch.toLowerCase()))
    .filter((item) => {
      const key = [socket.current?.id, item.id].sort().join(':');
      const history = privateMessages[key] || [];
      if (conversationFilter === 'Belum dibaca') return history.length > 0;
      if (conversationFilter === 'Favorit') return item.isFavorite || ['Budho Hurit', 'Nafiiii', 'Nafi'].includes(item.username);
      return true;
    });

  const conversationUsers = users
    .filter((item) => item.username !== username)
    .filter((item) => item.username.toLowerCase().includes(conversationSearch.toLowerCase()))
    .filter((item) => conversationFilter !== 'Belum dibaca' || privateMessages[[socket.current?.id, item.id].sort().join(':')]?.length);

  const filteredMessages = messages.filter((message) => {
    const partnerId = privatePartner?.id;
    if (!partnerId) return true;
    const key = privateKeyFor(partnerId);
    const conversation = privateMessages[key] || [];
    return conversation.some((message) => message.text.toLowerCase().includes(conversationSearch.toLowerCase()));
  });

  if (!joined) {
    return <main className="login-shell">
      <section className="login-card">
        <div className="brand-mark">N</div>
        <p className="eyebrow">NUSA COMMUNICATION</p>
        <h1>Temukan percakapanmu.</h1>
        <p className="login-copy">Masuk ke ruang obrolan bersama, kirim pesan, file, dan terhubung dengan timmu.</p>
        <form onSubmit={enterRoom}>
          <label htmlFor="username">Nama pengguna</label>
          <input id="username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="Misalnya, Budi" autoFocus />
          <label htmlFor="password">Kata sandi</label>
          <input id="password" type="password" value={adminPassword} onChange={(event) => setAdminPassword(event.target.value)} placeholder="Minimal 6 karakter" />
          <button type="submit">Masuk ke obrolan <span>→</span></button>
          {loginError && <div className="login-error">{loginError}</div>}
        </form>
      </section>
    </main>;
  }

  const conversationList = <main className="conversation-list-shell">
    <header className="conversation-list-header">
      <div className="conversation-profile"><div className="avatar">{username.slice(0, 1).toUpperCase()}</div><div><strong>{username}</strong><span>Online</span></div></div>
      <button className="conversation-menu" title="Menu">⋮</button>
    </header>
    <div className="conversation-search"><span>⌕</span><input value={conversationSearch} onChange={(event) => setConversationSearch(event.target.value)} placeholder="Cari atau mulai obrolan baru" /></div>
    <div className="conversation-tabs">
      {['Semua', 'Belum dibaca', 'Favorit'].map((tab) => <button key={tab} className={conversationFilter === tab ? 'active' : ''} onClick={() => setConversationFilter(tab)}>{tab}</button>)}
    </div>
    <div className="conversation-list">
      {filteredUsers.map((item) => {
        const preview = getConversationPreview(item);
        return <button className={privatePartner?.id === item.id ? 'conversation-row active' : 'conversation-row'} key={item.id} onClick={() => openPrivateChat(item)}>
          <div className="avatar conversation-avatar">{item.username.slice(0, 1).toUpperCase()}<i /></div>
          <div className="conversation-copy"><div><strong>{item.username}</strong>{preview.time && <time>{preview.time}</time>}</div><p>{preview.text}</p></div>
        </button>;
      })}
      {filteredUsers.length === 0 && <div className="conversation-empty">Tidak ada percakapan ditemukan</div>}
    </div>
  </main>;

  return <main className="app-shell">
    {!privatePartner && <div className="mobile-conversation-list">{conversationList}</div>}
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark small">N</div><strong>Nusa</strong></div>
      <div className="sidebar-title">Ruang obrolan <button aria-label="Tambah ruang">＋</button></div>
      <nav>
        {rooms.map((item) => <button key={item} className={room === item ? 'room active' : 'room'} onClick={() => changeRoom(item)}>
          <span className="hash">#</span><span>{item}</span>{room === item && <span className="unread">3</span>}
        </button>)}
      </nav>
      <div className="profile"><div className="avatar">{username.slice(0, 1).toUpperCase()}</div><div><strong>{username}</strong><span><i /> {currentUserId || 'Online'}</span></div></div>
      <div className="sidebar-title private-title">Pesan pribadi</div>
      <div className="private-conversations">
        {filteredUsers.map((item) => <button key={item.id} className={privatePartner?.id === item.id ? 'private-conversation active' : 'private-conversation'} onClick={() => openPrivateChat(item)}>
          <div className="avatar small-avatar">{item.username.slice(0, 1).toUpperCase()}<i /></div>
          <div><strong>{item.username}</strong><span>Obrolan pribadi</span></div>
        </button>)}
      </div>
    </aside>

    <section className="chat">
      <header className={privatePartner ? 'chat-header private-header' : 'chat-header'}>
        {privatePartner ? <>
          <button className="private-back" onClick={() => setPrivatePartner(null)} title="Kembali">←</button>
          <div className="private-person">
            <div className="avatar private-avatar">{privatePartner.username.slice(0, 1).toUpperCase()}</div>
            <div><h2>{privatePartner.username}</h2><p>{users.some((item) => item.id === privatePartner.id) ? 'online' : 'offline'}</p></div>
          </div>
          <div className="private-actions"><button title="Panggilan video" onClick={() => startCall(privatePartner)}>▰</button><button title="Panggilan suara">⌕</button><button title="Menu">⋮</button></div>
        </> : <>
          <div><span className="header-hash">#</span><div><h2>{room}</h2><p>{users.filter((item) => item.room === room).length} anggota online</p></div></div>
          <div className="header-actions"><button aria-label="Cari">⌕</button><button aria-label="Info">ⓘ</button></div>
        </>}
      </header>

      <div className="messages">
        {privatePartner ? (() => {
          const key = privateKeyFor(privatePartner.id);
          const conversation = privateMessages[key] || [];
          return <>
            <div className="private-date">{new Date().toLocaleDateString('id-ID', { day: 'numeric', month: 'long', year: 'numeric' })}</div>
            <div className="private-notice">🔒 Pesan dan panggilan pribadi dienkripsi. Hanya orang yang terlibat dalam obrolan ini yang dapat membacanya.</div>
            {conversation.map((message) => {
              const own = message.fromId === socket.current?.id;
              return <div className={`bubble-row ${own ? 'own' : ''}`} key={message.id}>
                <div className="chat-bubble"><div className="bubble-text">{message.text}</div>
                  {message.attachment && <a className="bubble-file" href={`${SERVER}${message.attachment.url}`} target="_blank">📎 {message.attachment.name}</a>}
                  <time>{new Date(message.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</time>
                </div>
              </div>;
            })}
            {privateTyping && <div className="typing private-typing">{privatePartner.username} sedang mengetik…</div>}
          </>;
        })() : <>
          <div className="channel-intro"><div className="large-hash">#</div><h2>Selamat datang di #{room}</h2><p>Ruang ini dibuat untuk obrolan yang menghubungkan semua orang.</p></div>
          {filteredMessages.map((message) => message.system ? <div className="system-message" key={message.id}>{message.text}</div> : <article
            className="message room-message-clickable"
            key={message.id}
            role={message.username !== username ? 'button' : undefined}
            tabIndex={message.username !== username ? 0 : undefined}
            onClick={() => openPrivateChatFromMessage(message)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                openPrivateChatFromMessage(message);
              }
            }}
          >
            <div className="message-content">
              <div className="message-sender">{message.username}</div>
              <div className="message-text">{message.text}</div>
            </div>
            <time className="message-time">{new Date(message.createdAt).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</time>
          </article>)}
        </>}
      </div>

      <div className="input-area">
        <form className={privatePartner ? 'private-message-form' : 'message-form'} onSubmit={privatePartner ? submitPrivateMessage : submitMessage}>
          <label className="file-upload-label" title="Lampirkan file">
            ＋
            <input type="file" onChange={uploadFile} disabled={uploading} />
          </label>
          <input
            value={text}
            onChange={(event) => privatePartner ? handlePrivateTyping(event.target.value) : handleTyping(event.target.value)}
            placeholder={privatePartner ? `Ketik pesan untuk ${privatePartner.username}` : 'Ketik pesan'}
            disabled={uploading}
          />
          <button className="chat-send-button" type="submit" disabled={uploading} aria-label="Kirim">➤</button>
        </form>
        {uploading && <div className="uploading">Mengunggah file…</div>}
        {(privatePartner ? privateTyping : typing.length > 0) && (
          <div className="typing">{privatePartner ? `${privatePartner.username} sedang mengetik…` : `${typing.join(', ')} sedang mengetik…`}</div>
        )}
      </div>
    </section>

    {isAdmin && adminData && <aside className="admin-panel">
      <div className="admin-title">Data Terkontrol <strong>Admin</strong></div>
      <div className="admin-section">
        <h3>Pengguna & ID</h3>
        {adminData.users.map((item) => <div className="admin-row" key={item.id}><span>{item.username}</span><code>{item.userId}</code><small>{item.ip}</small></div>)}
      </div>
      <div className="admin-section">
        <h3>Riwayat Login</h3>
        {adminData.loginHistory.slice(-8).reverse().map((item, index) => <div className="admin-row" key={`${item.userId}-${index}`}><span>{item.username}</span><code>{item.userId}</code><small>{item.ip}</small></div>)}
      </div>
    </aside>}
  </main>;
}

const root = createRoot(document.getElementById('root'));
root.render(<App />);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
