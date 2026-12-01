import { describe, expect, it } from 'vitest';
import { ATTACHMENT_RULE, ChatSession, MAX_ATTACHMENTS, attachmentProblem, chatSessionFor, formatBytes } from './chatSession';
import { SAMPLE_CONVERSATION } from './sampleConversation';

const file = (name: string, type = 'image/png', size = 1000) => ({ name, type, size }) as unknown as File;

function fakeUrls() {
  const live = new Set<string>();
  let n = 0;
  return {
    live,
    create: () => {
      const u = `blob:${++n}`;
      live.add(u);
      return u;
    },
    revoke: (u: string) => void live.delete(u),
  };
}

describe('ChatSession (Plan/11 §5.2-5.3)', () => {
  it('refuses wrong types, big files and a fifth picture', () => {
    expect(attachmentProblem({ type: 'image/png', size: 5 }, 0)).toBeNull();
    expect(attachmentProblem({ type: 'image/gif', size: 5 }, 0)).toBe(ATTACHMENT_RULE);
    expect(attachmentProblem({ type: 'image/webp', size: 11 * 1024 * 1024 }, 0)).toBe(ATTACHMENT_RULE);
    expect(attachmentProblem({ type: 'image/jpeg', size: 5 }, MAX_ATTACHMENTS)).toMatch(/Up to 4/);
    expect(formatBytes(1.25 * 1024 * 1024)).toBe('1.3 MB');
    expect(formatBytes(340 * 1024)).toBe('340 KB');
  });

  it('keeps attachments with roles, revokes their URLs on remove, and notifies per change', () => {
    const urls = fakeUrls();
    const s = new ChatSession('p1', urls);
    let heard = 0;
    s.subscribe(() => heard++);
    expect(s.addFiles([file('sketch.png'), file('ref.jpg', 'image/jpeg'), file('anim.gif', 'image/gif')])).toBe(2);
    expect(s.attachments.map((a) => a.role)).toEqual(['sketch', 'reference']);
    expect(s.attachError).toBe(ATTACHMENT_RULE);
    s.setRole(s.attachments[1].id, 'mood');
    expect(s.attachments[1].role).toBe('mood');
    s.addFiles([file('3.png'), file('4.png'), file('5.png')]);
    expect(s.attachments).toHaveLength(MAX_ATTACHMENTS);
    expect(s.attachError).toMatch(/Up to 4/);
    s.removeAttachment(s.attachments[0].id);
    expect(urls.live.size).toBe(3);
    expect(heard).toBe(4);
  });

  it('typing is quiet; a replaced draft bumps its epoch; one session per map', () => {
    const s = new ChatSession('p2', fakeUrls());
    let heard = 0;
    s.subscribe(() => heard++);
    s.setDraftQuietly('Volcanic north');
    expect(heard).toBe(0);
    s.replaceDraft('Archipelago');
    expect(s.draftEpoch).toBe(1);
    expect(heard).toBe(1);
    expect(chatSessionFor('map-a')).toBe(chatSessionFor('map-a'));
    expect(chatSessionFor('map-a')).not.toBe(chatSessionFor('map-b'));
  });

  it('the sample conversation shows every card state, each one an example', () => {
    const kinds = SAMPLE_CONVERSATION.map((m) => m.kind);
    for (const k of ['user', 'reply', 'plan', 'applying', 'done', 'error']) expect(kinds).toContain(k);
  });
});
