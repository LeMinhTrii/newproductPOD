'use client';
import { useCallback, useEffect, useState } from 'react';

const time = (iso) => (iso ? new Date(iso).toLocaleString('vi-VN') : 'chưa');
const METHOD = { woo: 'WooCommerce API', shopify: 'Shopify API', wordpress: 'WordPress API', sitemap: 'Sitemap', html: 'Đọc HTML' };

export default function Page() {
  const [password, setPassword] = useState('');
  const [data, setData] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [url, setUrl] = useState('');
  const [pattern, setPattern] = useState('');

  const api = useCallback(async (path, method = 'GET', body, pass) => {
    const res = await fetch(path, {
      method,
      headers: {
        'x-admin-password': encodeURIComponent(pass ?? sessionStorage.getItem('pw') ?? ''),
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({ error: `Lỗi máy chủ (${res.status})` }));
    if (!res.ok) throw new Error(json.error || res.status);
    return json;
  }, []);

  const load = useCallback(async (pass) => setData(await api('/api/sites', 'GET', undefined, pass)), [api]);

  useEffect(() => {
    if (sessionStorage.getItem('pw')) load().catch((e) => setMessage(e.message));
  }, [load]);

  const run = async (label, fn) => {
    setBusy(label);
    setMessage(`${label}…`);
    try {
      setMessage((await fn()) || 'Xong.');
      await load();
    } catch (error) {
      setMessage(`Lỗi: ${error.message}`);
    }
    setBusy('');
  };

  const describe = (out) =>
    out.skipped ||
    out.results.map((r) => (r.ok ? (r.reading ? `⏳ ${r.name}: đã đọc ${r.total} sản phẩm, lượt sau đọc tiếp` : `✅ ${r.name}: ${r.total} sản phẩm, ${r.new} mới`) : `❌ ${r.name}: ${r.error}`)).join('\n') +
      (out.leftForNextRun ? `\nCòn ${out.leftForNextRun} web sẽ quét ở lượt sau.` : '');

  if (!data) {
    return (
      <main>
        <h1>Theo dõi sản phẩm mới</h1>
        <form
          className="card row"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await load(password);
              sessionStorage.setItem('pw', password);
              setMessage('');
            } catch (error) {
              setMessage(error.message);
            }
          }}
        >
          <div className="grow">
            <input type="password" placeholder="Mật khẩu quản lý" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <button className="primary">Đăng nhập</button>
        </form>
        {message && <p className="bad">{message}</p>}
      </main>
    );
  }

  return (
    <main>
      <h1>Theo dõi sản phẩm mới</h1>
      <div className="row" style={{ marginBottom: 12 }}>
        <button className="primary" disabled={!!busy} onClick={() => run('Đang quét tất cả', async () => describe(await api('/api/scan', 'POST')))}>
          Quét ngay
        </button>
        <button disabled={!!busy} onClick={() => run('Đang gửi tin thử', async () => { await api('/api/telegram-test', 'POST'); return 'Đã gửi, kiểm tra Telegram.'; })}>
          Gửi thử Telegram
        </button>
      </div>
      {message && <div className="card notice">{message}</div>}

      <form
        className="card row"
        onSubmit={(e) => {
          e.preventDefault();
          run('Đang thêm', async () => {
            await api('/api/sites', 'POST', { url, linkPattern: pattern });
            setUrl('');
            setPattern('');
            return 'Đã thêm. Bấm "Đọc thử" để kiểm tra.';
          });
        }}
      >
        <div className="grow">
          <input required placeholder="https://website-moi.com/shop/" value={url} onChange={(e) => setUrl(e.target.value)} />
        </div>
        <div className="grow">
          <input placeholder="Mẫu link sản phẩm (tuỳ chọn), vd /item/" value={pattern} onChange={(e) => setPattern(e.target.value)} />
        </div>
        <button className="primary" disabled={!!busy}>Thêm website</button>
      </form>

      <h2>Website đang theo dõi ({data.sites.length})</h2>
      {data.sites.map((site) => {
        const s = site.state;
        const call = (body) => api(`/api/sites/${site.id}`, 'POST', body);
        return (
          <div className="card" key={site.id}>
            <div>
              <b><a href={site.url} target="_blank" rel="noreferrer">{site.name}</a></b>{' '}
              {!site.enabled ? <span className="muted">Tạm dừng</span> : s.lastError ? <span className="bad">Lỗi</span> : s.method && !s.full ? <span className="muted">Đang đọc toàn bộ sản phẩm…</span> : s.method ? <span className="ok">Đang theo dõi</span> : <span className="muted">Chờ quét lần đầu</span>}
            </div>
            <div className="muted">
              {s.method ? `${METHOD[s.method]} · ${s.total || 0}${s.expected ? ` / web ghi ${s.expected}` : ''} sản phẩm · ` : ''}Quét lần cuối: {time(s.lastCheckedAt)}
              {site.linkPattern && ` · Mẫu link: ${site.linkPattern}`}
            </div>
            {s.lastError && <div className="bad muted" style={{ overflowWrap: 'anywhere' }}>{s.lastError}</div>}
            <div className="row" style={{ marginTop: 8 }}>
              <button disabled={!!busy} onClick={() => run(`Đang đọc thử ${site.name}`, async () => {
                const out = await call({ action: 'preview' });
                return `${site.name}: trang đầu đọc được ${out.count} sản phẩm bằng ${out.method} (bấm Quét để đọc toàn bộ)\n${out.sample.map((p) => `• ${p.title || p.url}`).join('\n')}`;
              })}>Đọc thử</button>
              <button disabled={!!busy} onClick={() => run(`Đang quét ${site.name}`, async () => describe(await call({ action: 'check' })))}>Quét</button>
              <button disabled={!!busy} onClick={() => confirm('Dò lại cách đọc và lấy mốc sản phẩm mới từ đầu?') && run(`Đang dò lại ${site.name}`, async () => describe(await call({ action: 'reset' })))}>Dò lại</button>
              <button disabled={!!busy} onClick={() => run('Đang lưu', async () => { await api(`/api/sites/${site.id}`, 'PATCH', { enabled: !site.enabled }); })}>
                {site.enabled ? 'Tạm dừng' : 'Bật lại'}
              </button>
              <button className="danger" disabled={!!busy} onClick={() => confirm(`Xoá ${site.name}?`) && run('Đang xoá', async () => { await api(`/api/sites/${site.id}`, 'DELETE'); })}>Xoá</button>
            </div>
          </div>
        );
      })}

      <h2>Sản phẩm mới phát hiện gần đây</h2>
      {!data.recent.length && <p className="muted">Chưa có. Lần quét đầu chỉ ghi nhận sản phẩm đang có.</p>}
      {data.recent.map((p, i) => (
        <div className="card recent" key={i}>
          {p.image && <img src={p.image} alt="" />}
          <div>
            <a href={p.url} target="_blank" rel="noreferrer">{p.title}</a>
            <div className="muted">{p.site} · {time(p.at)}</div>
          </div>
        </div>
      ))}
    </main>
  );
}
