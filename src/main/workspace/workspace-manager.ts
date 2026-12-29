import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AiChatMessage,
  WorkspaceFolder,
  WorkspaceSessionDetail,
  WorkspaceSessionSummary,
} from '../../shared/types';
import { JsonStateStore } from '../security/secret-store';

interface PersistedWorkspaceState {
  workspaces: WorkspaceFolder[];
  sessionsIndex: WorkspaceSessionSummary[];
}

function slugifyFolder(name: string): string {
  const clean = name
    .trim()
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/\s+/g, '-');
  return clean || `workspace-${Date.now()}`;
}

/**
 * Mirrors DeepSeek Harness `ui-workspace` + `packages/workspace` + `packages/session`:
 * - Left-Middle sidebar manages multiple Workspace Folders (工作目录)
 * - Each Workspace Folder isolates and persists multiple mounted AI/Strategy Sessions on disk
 */
export class WorkspaceSessionManager {
  private rootWorkspacesDir: string;
  private sessionsStoreDir: string;
  private store: JsonStateStore<PersistedWorkspaceState>;

  constructor(dataDir: string) {
    this.rootWorkspacesDir = path.join(dataDir, 'workspaces');
    this.sessionsStoreDir = path.join(dataDir, 'sessions');
    fs.mkdirSync(this.rootWorkspacesDir, { recursive: true });
    fs.mkdirSync(this.sessionsStoreDir, { recursive: true });

    this.store = new JsonStateStore<PersistedWorkspaceState>(dataDir, 'workspaces-index.json', {
      workspaces: [],
      sessionsIndex: [],
    });

    this.ensureDefaultWorkspaces();
  }

  private ensureDefaultWorkspaces(): void {
    const cur = this.store.get();
    if (cur.workspaces.length > 0) return;

    const defaults = [
      { name: '价值护城河长期池', slug: 'value-moat-pool', expanded: true },
      { name: 'AI算力与硬科技成长', slug: 'tech-growth-alpha', expanded: false },
      { name: '财报与现金流排雷', slug: 'financial-forensics', expanded: false },
    ];

    const now = Date.now();
    const created: WorkspaceFolder[] = defaults.map((d, idx) => {
      const folderPath = path.join(this.rootWorkspacesDir, d.slug);
      fs.mkdirSync(folderPath, { recursive: true });
      return {
        id: `ws-${d.slug}`,
        name: d.name,
        folderPath,
        expanded: d.expanded,
        pinned: idx === 0,
        createdAt: now + idx,
        updatedAt: now + idx,
      };
    });

    this.store.update({ workspaces: created });
  }

  private sessionFilePath(sessionId: string): string {
    return path.join(this.sessionsStoreDir, `${sessionId}.json`);
  }

  listSnapshot(): {
    workspaces: WorkspaceFolder[];
    sessions: WorkspaceSessionSummary[];
  } {
    const st = this.store.get();
    return {
      workspaces: [...st.workspaces].sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      }),
      sessions: [...st.sessionsIndex].sort((a, b) => {
        if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
        return b.updatedAt - a.updatedAt;
      }),
    };
  }

  createWorkspace(input: { name: string; customPath?: string }): WorkspaceFolder {
    const st = this.store.get();
    const name = input.name.trim() || `策略工作区 #${st.workspaces.length + 1}`;
    const folderPath = input.customPath?.trim()
      ? path.resolve(input.customPath.trim())
      : path.join(this.rootWorkspacesDir, `${slugifyFolder(name)}-${crypto.randomUUID().slice(0, 4)}`);

    fs.mkdirSync(folderPath, { recursive: true });
    const now = Date.now();
    const ws: WorkspaceFolder = {
      id: `ws-${crypto.randomUUID().slice(0, 8)}`,
      name,
      folderPath,
      expanded: true,
      createdAt: now,
      updatedAt: now,
    };
    this.store.update({ workspaces: [ws, ...st.workspaces] });
    return ws;
  }

  updateWorkspace(
    id: string,
    patch: Partial<{ name: string; expanded: boolean; pinned: boolean }>,
  ): WorkspaceFolder {
    const st = this.store.get();
    const idx = st.workspaces.findIndex((w) => w.id === id);
    if (idx === -1) throw new Error('未找到该工作目录');

    const updated: WorkspaceFolder = {
      ...st.workspaces[idx],
      ...(patch.name !== undefined ? { name: patch.name.trim() || st.workspaces[idx].name } : {}),
      ...(patch.expanded !== undefined ? { expanded: patch.expanded } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      updatedAt: patch.name !== undefined ? Date.now() : st.workspaces[idx].updatedAt,
    };

    const next = [...st.workspaces];
    next[idx] = updated;
    this.store.update({ workspaces: next });
    return updated;
  }

  deleteWorkspace(id: string): void {
    const st = this.store.get();
    if (st.workspaces.length <= 1) {
      throw new Error('至少需要保留一个工作目录');
    }
    const orphanSessions = st.sessionsIndex.filter((s) => s.workspaceId === id);
    for (const s of orphanSessions) {
      const fp = this.sessionFilePath(s.id);
      if (fs.existsSync(fp)) fs.unlinkSync(fp);
    }
    this.store.update({
      workspaces: st.workspaces.filter((w) => w.id !== id),
      sessionsIndex: st.sessionsIndex.filter((s) => s.workspaceId !== id),
    });
  }

  createSession(input: {
    workspaceId?: string;
    title?: string;
    focusStock?: string | null;
  }): WorkspaceSessionDetail {
    const st = this.store.get();
    const targetWs =
      st.workspaces.find((w) => w.id === input.workspaceId) || st.workspaces[0];

    const now = Date.now();
    const sessionId = `sess-${crypto.randomUUID().slice(0, 10)}`;
    const summary: WorkspaceSessionSummary = {
      id: sessionId,
      workspaceId: targetWs.id,
      title: input.title?.trim() || '新投研会话',
      messageCount: 0,
      lastPreview: '空白会话 · 输入 / 唤起投研技能',
      focusStock: input.focusStock ?? null,
      createdAt: now,
      updatedAt: now,
    };

    const detail: WorkspaceSessionDetail = {
      ...summary,
      messages: [],
    };
    fs.writeFileSync(this.sessionFilePath(sessionId), JSON.stringify(detail, null, 2), 'utf-8');

    // Auto-expand parent workspace when a new session is mounted
    const nextWs = st.workspaces.map((w) =>
      w.id === targetWs.id ? { ...w, expanded: true, updatedAt: now } : w,
    );
    this.store.update({
      workspaces: nextWs,
      sessionsIndex: [summary, ...st.sessionsIndex],
    });
    return detail;
  }

  getSession(sessionId: string): WorkspaceSessionDetail | null {
    const fp = this.sessionFilePath(sessionId);
    if (!fs.existsSync(fp)) return null;
    try {
      return JSON.parse(fs.readFileSync(fp, 'utf-8')) as WorkspaceSessionDetail;
    } catch {
      return null;
    }
  }

  saveSessionMessages(
    sessionId: string,
    messages: AiChatMessage[],
    focusStock?: string | null,
  ): WorkspaceSessionDetail {
    const existing = this.getSession(sessionId);
    if (!existing) throw new Error('会话不存在或已被删除');

    // Auto-derive concise session title from first user prompt if still untitled
    let title = existing.title;
    const firstUser = messages.find((m) => m.role === 'user');
    if (firstUser && (title === '新投研会话' || title === '新会话')) {
      const cleaned = firstUser.content.replace(/^\/[a-zA-Z0-9_-]+\s*/, '').trim() || firstUser.content;
      title = cleaned.slice(0, 22) + (cleaned.length > 22 ? '…' : '');
    }

    const lastMsg = messages[messages.length - 1];
    const lastPreview = lastMsg
      ? (lastMsg.deliverable?.title || lastMsg.content || lastMsg.error || '').slice(0, 48)
      : existing.lastPreview;

    const now = Date.now();
    const updatedDetail: WorkspaceSessionDetail = {
      ...existing,
      title,
      messages,
      messageCount: messages.length,
      lastPreview,
      focusStock: focusStock !== undefined ? focusStock : existing.focusStock,
      updatedAt: now,
    };

    fs.writeFileSync(
      this.sessionFilePath(sessionId),
      JSON.stringify(updatedDetail, null, 2),
      'utf-8',
    );

    // Also mirror latest deliverable markdown summary into the physical workspace directory!
    if (lastMsg?.deliverable) {
      const ws = this.store.get().workspaces.find((w) => w.id === existing.workspaceId);
      if (ws && fs.existsSync(ws.folderPath)) {
        try {
          const reportsDir = path.join(ws.folderPath, 'deliverables');
          fs.mkdirSync(reportsDir, { recursive: true });
          const mdLines = [
            `# ${lastMsg.deliverable.title}`,
            `> 生成时间: ${new Date(lastMsg.deliverable.createdAt).toLocaleString('zh-CN')}`,
            `> 方法论: ${lastMsg.deliverable.methodology}`,
            '',
            ...lastMsg.deliverable.picks.map(
              (p, i) =>
                `### ${i + 1}. ${p.name} (${p.thscode}) — [${p.tag}]\n- **核心逻辑**：${p.thesis}\n- **风险跟踪**：${p.riskNote}\n`,
            ),
          ];
          fs.writeFileSync(
            path.join(reportsDir, `${sessionId}-latest.md`),
            mdLines.join('\n'),
            'utf-8',
          );
        } catch {
          // ignore filesystem mirror failure
        }
      }
    }

    const { messages: _m, ...summary } = updatedDetail;
    const st = this.store.get();
    this.store.update({
      sessionsIndex: st.sessionsIndex.map((s) => (s.id === sessionId ? summary : s)),
    });
    return updatedDetail;
  }

  updateSessionMeta(
    sessionId: string,
    patch: Partial<{ title: string; pinned: boolean; archived: boolean }>,
  ): WorkspaceSessionSummary {
    const detail = this.getSession(sessionId);
    if (!detail) throw new Error('未找到会话');

    const updatedDetail: WorkspaceSessionDetail = {
      ...detail,
      ...(patch.title !== undefined ? { title: patch.title.trim() || detail.title } : {}),
      ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
      ...(patch.archived !== undefined ? { archived: patch.archived } : {}),
      updatedAt: Date.now(),
    };
    fs.writeFileSync(
      this.sessionFilePath(sessionId),
      JSON.stringify(updatedDetail, null, 2),
      'utf-8',
    );
    const { messages: _m, ...summary } = updatedDetail;
    const st = this.store.get();
    this.store.update({
      sessionsIndex: st.sessionsIndex.map((s) => (s.id === sessionId ? summary : s)),
    });
    return summary;
  }

  deleteSession(sessionId: string): void {
    const fp = this.sessionFilePath(sessionId);
    if (fs.existsSync(fp)) fs.unlinkSync(fp);
    const st = this.store.get();
    this.store.update({
      sessionsIndex: st.sessionsIndex.filter((s) => s.id !== sessionId),
    });
  }
}
