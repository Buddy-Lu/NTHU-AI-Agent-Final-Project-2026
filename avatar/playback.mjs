// One speech queue per server, shared by every browser and embedded avatar.
import { randomUUID } from 'node:crypto';

export function createPlaybackHub({ busy = () => false } = {}) {
  const pages = new Set(), ids = new Map();
  let owner = null, nextOwner = null;
  const write = (page, message) => page.write(`data: ${JSON.stringify(message)}\n\n`);
  const role = page => ({ id: ids.get(page), active: page === owner, pending: page === nextOwner });
  const notify = () => { for (const page of pages) write(page, { playback: role(page) }); };
  return {
    pages,
    isOwner(id) { return !!owner && ids.get(owner) === id; },
    connect(page) {
      pages.add(page); ids.set(page, randomUUID());
      owner ??= page;
      notify();
      return () => {
        pages.delete(page); ids.delete(page);
        if (nextOwner === page) nextOwner = null;
        if (owner === page) { owner = nextOwner || pages.values().next().value || null; nextOwner = null; }
        notify(); // Future clips can use another page; never replay an interrupted clip.
      };
    },
    claim(id) {
      const page = [...pages].find(p => ids.get(p) === id);
      if (!page) throw Object.assign(new Error('播放器已重新連線，請再試一次。'), { status: 409 });
      if (page !== owner) {
        if (busy()) nextOwner = page;
        else { owner = page; nextOwner = null; }
        notify();
      }
      return role(page);
    },
    settled() {
      if (!busy() && nextOwner) { owner = nextOwner; nextOwner = null; notify(); }
    },
    push(message) {
      if (message.say) { if (owner) write(owner, message); }
      else for (const page of pages) write(page, message);
    },
  };
}
