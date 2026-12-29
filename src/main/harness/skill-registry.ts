import fs from 'node:fs';
import path from 'node:path';
import type { FdcSkillDetail, FdcSkillSummary } from '../../shared/types';
import { JsonStateStore } from '../security/secret-store';

interface ParsedSkillFile {
  name: string;
  title: string;
  description: string;
  tags: string[];
  slashCommand: string;
  markdownBody: string;
  rawContent: string;
}

function parseSkillMarkdown(rawContent: string, fallbackName: string): ParsedSkillFile {
  const normalized = rawContent.replace(/\r\n/g, '\n');
  let meta: Record<string, string> = {};
  let body = normalized;

  if (normalized.startsWith('---\n')) {
    const endIdx = normalized.indexOf('\n---\n', 4);
    if (endIdx !== -1) {
      const fmText = normalized.slice(4, endIdx);
      body = normalized.slice(endIdx + 5).trim();
      for (const line of fmText.split('\n')) {
        const colon = line.indexOf(':');
        if (colon !== -1) {
          const k = line.slice(0, colon).trim();
          const v = line.slice(colon + 1).trim();
          meta[k] = v;
        }
      }
    }
  }

  const name = (meta.name || fallbackName).replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
  const title = meta.title || name;
  const description = meta.description || '自定义股票分析与筛选技能';
  let tags: string[] = [];
  if (meta.tags) {
    const cleaned = meta.tags.replace(/^\[|\]$/g, '');
    tags = cleaned
      .split(',')
      .map((t) => t.trim())
      .filter(Boolean);
  }
  const slashCommand = meta.slashCommand
    ? meta.slashCommand.startsWith('/')
      ? meta.slashCommand
      : `/${meta.slashCommand}`
    : `/${name}`;

  return {
    name,
    title,
    description,
    tags,
    slashCommand,
    markdownBody: body,
    rawContent,
  };
}

/**
 * Mirrors DeepSeek Harness (`@deepseek-ai/dsh-skill` + `skill-filesystem` + `tool-skill`):
 * - Discovers `<root>/<name>/SKILL.md` from bundled skills and user workspace skills
 * - Exposes lightweight progressive-disclosure summaries (`listSummaries()`)
 * - Loads full SKILL.md instructions only on demand (`getSkill(name)`)
 */
export class SkillRegistry {
  private bundledSkillsDir: string;
  private userSkillsDir: string;
  private stateStore: JsonStateStore<{ disabledSkills: string[] }>;

  constructor(bundledSkillsDir: string, dataDir: string) {
    this.bundledSkillsDir = bundledSkillsDir;
    this.userSkillsDir = path.join(dataDir, 'skills');
    fs.mkdirSync(this.userSkillsDir, { recursive: true });
    this.stateStore = new JsonStateStore<{ disabledSkills: string[] }>(
      dataDir,
      'skills-state.json',
      { disabledSkills: [] },
    );
  }

  getUserSkillsDir(): string {
    return this.userSkillsDir;
  }

  private scanDir(rootDir: string, builtIn: boolean): Map<string, FdcSkillDetail> {
    const map = new Map<string, FdcSkillDetail>();
    if (!fs.existsSync(rootDir)) return map;
    const disabled = new Set(this.stateStore.get().disabledSkills);

    for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const skillMd = path.join(rootDir, entry.name, 'SKILL.md');
        if (fs.existsSync(skillMd)) {
          const raw = fs.readFileSync(skillMd, 'utf-8');
          const parsed = parseSkillMarkdown(raw, entry.name);
          map.set(parsed.name, {
            ...parsed,
            builtIn,
            enabled: !disabled.has(parsed.name),
            filePath: skillMd,
          });
        }
      } else if (entry.isFile() && entry.name.endsWith('.md')) {
        const full = path.join(rootDir, entry.name);
        const baseName = entry.name.replace(/\.md$/i, '');
        const raw = fs.readFileSync(full, 'utf-8');
        const parsed = parseSkillMarkdown(raw, baseName);
        map.set(parsed.name, {
          ...parsed,
          builtIn,
          enabled: !disabled.has(parsed.name),
          filePath: full,
        });
      }
    }
    return map;
  }

  private resolveAll(): Map<string, FdcSkillDetail> {
    const bundled = this.scanDir(this.bundledSkillsDir, true);
    const custom = this.scanDir(this.userSkillsDir, false);
    // User skills override bundled skills of the same name (same precedence rule as DSH skill-filesystem)
    const merged = new Map<string, FdcSkillDetail>(bundled);
    for (const [k, v] of custom.entries()) {
      merged.set(k, v);
    }
    return merged;
  }

  listSummaries(): FdcSkillSummary[] {
    return Array.from(this.resolveAll().values()).map(
      ({ markdownBody: _b, rawContent: _r, ...summary }) => summary,
    );
  }

  getSkill(nameOrSlash: string): FdcSkillDetail | null {
    const clean = nameOrSlash.trim().replace(/^\//, '').toLowerCase();
    const all = this.resolveAll();
    if (all.has(clean)) return all.get(clean)!;
    for (const sk of all.values()) {
      if (sk.slashCommand.replace(/^\//, '').toLowerCase() === clean) {
        return sk;
      }
    }
    return null;
  }

  toggleSkill(name: string, enabled: boolean): FdcSkillSummary[] {
    const cur = new Set(this.stateStore.get().disabledSkills);
    if (enabled) cur.delete(name);
    else cur.add(name);
    this.stateStore.update({ disabledSkills: Array.from(cur) });
    return this.listSummaries();
  }

  saveSkill(input: {
    name: string;
    title: string;
    description: string;
    tags: string[];
    slashCommand?: string;
    markdownBody: string;
  }): FdcSkillDetail {
    const slug = input.name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '');
    if (!slug) throw new Error('Skill 标识名必须包含英文或数字字符（如 my-dividend-strategy）');

    const slash = input.slashCommand?.trim()
      ? input.slashCommand.trim().startsWith('/')
        ? input.slashCommand.trim()
        : `/${input.slashCommand.trim()}`
      : `/${slug}`;

    const dir = path.join(this.userSkillsDir, slug);
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, 'SKILL.md');

    const content = `---
name: ${slug}
title: ${input.title.trim() || slug}
description: ${input.description.trim() || '自定义投资研究与筛选技能'}
tags: [${input.tags.map((t) => t.trim()).filter(Boolean).join(', ')}]
slashCommand: ${slash}
---

${input.markdownBody.trim()}
`;
    fs.writeFileSync(filePath, content, 'utf-8');
    return this.getSkill(slug)!;
  }

  deleteCustomSkill(name: string): void {
    const skill = this.getSkill(name);
    if (!skill) return;
    if (skill.builtIn) {
      throw new Error('内置核心 Skill 不可物理删除，你可以通过开关将其禁用或创建同名自定义覆盖。');
    }
    const parentDir = path.dirname(skill.filePath);
    if (parentDir.startsWith(this.userSkillsDir) && parentDir !== this.userSkillsDir) {
      fs.rmSync(parentDir, { recursive: true, force: true });
    } else if (fs.existsSync(skill.filePath)) {
      fs.unlinkSync(skill.filePath);
    }
  }
}
