// Keep behavior aligned with client/src/session/conversationVisibility.ts.
// Both implementations run the shared conversation-visibility fixtures.
const record = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const INTERNAL_ORIGINS = new Set(['agent', 'subagent', 'sub_agent', 'harness', 'system', 'developer', 'tool', 'agents_md']);
const ENVELOPE = /^\s*<(?:subagent_notification|agent_notification|agent_message|inter_agent_message|teammate-message|task_notification)(?:\s|>)/i;
const CONTEXT = /^\s*<(environment_context|system-reminder|permissions|user_instructions|turn_aborted|context|instructions)(?:\s[^>]*)?>[\s\S]*?<\/\1>\s*/i;
/** Match protocol envelopes only. Mentions and quoted examples remain user text. */
export function visibleUserText(value) {
    let text = value;
    if (ENVELOPE.test(text) || /^\s*Message Type:\s*(?:MESSAGE|FINAL_ANSWER)\s*\nTask name:/i.test(text))
        return null;
    if (/^\s*# AGENTS\.md instructions/.test(text))
        return null;
    let stripped;
    while ((stripped = text.replace(CONTEXT, '')) !== text)
        text = stripped;
    if (/^\s*<(?:environment_context|permissions instructions|system-reminder|local-command-caveat)(?:\s|>)/i.test(text))
        return null;
    const reply = /^\s*<send_user_message_question_reply>\s*([\s\S]*?)\s*<\/send_user_message_question_reply>\s*$/.exec(text);
    if (reply) {
        try {
            const answers = JSON.parse(reply[1]);
            if (Array.isArray(answers))
                text = answers.slice(0, 20).map(record).filter(a => typeof a.answer === 'string')
                    .map(a => [typeof a.question === 'string' ? a.question : '', a.answer].filter(Boolean).join('\n')).join('\n\n');
        }
        catch {
            return null;
        }
    }
    return text.trim() ? text : null;
}
/** Typed provenance is checked before preview truncation loses its envelope. */
export function conversationUserText(value) {
    const item = record(value), source = record(item.source), provenance = record(item.provenance);
    if (item.isMeta || item.isSidechain || item.isCompactSummary || source.subagent || source.subAgent
        || INTERNAL_ORIGINS.has(String(source.type ?? item.source ?? provenance.type)))
        return null;
    let metadata = item.internal_chat_message_metadata_passthrough;
    if (typeof metadata === 'string') {
        try {
            metadata = JSON.parse(metadata);
        }
        catch {
            metadata = null;
        }
    }
    const meta = record(metadata);
    const origins = Array.isArray(meta.content_item_metadata) ? meta.content_item_metadata : [];
    const kinds = Array.isArray(meta.content_item_kinds) ? meta.content_item_kinds : [];
    const parts = Array.isArray(item.content) ? item.content : typeof item.content === 'string' ? [{ type: 'text', text: item.content }] : [];
    const text = parts.flatMap((part, index) => {
        const p = record(part), origin = record(record(origins[index]).provenance).type;
        if (INTERNAL_ORIGINS.has(String(origin)) || (typeof kinds[index] === 'string' && /^(?:agents_md|environments|harness|subagent)\./.test(kinds[index])))
            return [];
        if (['image', 'localImage', 'input_image'].includes(String(p.type)))
            return ['[图片]'];
        if (!['text', 'input_text', 'output_text'].includes(String(p.type)) || typeof p.text !== 'string')
            return [];
        const visible = visibleUserText(p.text);
        return visible === null ? [] : [visible];
    }).join('\n');
    return text.trim() ? text : null;
}

/** Structured image attachments on a user message (local paths or data URLs), filtered by the same provenance rules. */
export function conversationUserImages(value) {
    const item = record(value), source = record(item.source), provenance = record(item.provenance);
    if (item.isMeta || item.isSidechain || item.isCompactSummary || source.subagent || source.subAgent
        || INTERNAL_ORIGINS.has(String(source.type ?? item.source ?? provenance.type)))
        return [];
    let metadata = item.internal_chat_message_metadata_passthrough;
    if (typeof metadata === 'string') {
        try { metadata = JSON.parse(metadata); } catch { metadata = null; }
    }
    const meta = record(metadata);
    const origins = Array.isArray(meta.content_item_metadata) ? meta.content_item_metadata : [];
    const kinds = Array.isArray(meta.content_item_kinds) ? meta.content_item_kinds : [];
    const parts = Array.isArray(item.content) ? item.content : [];
    const out = [];
    parts.forEach((part, index) => {
        if (out.length >= 12) return;
        const p = record(part), origin = record(record(origins[index]).provenance).type;
        if (INTERNAL_ORIGINS.has(String(origin)) || (typeof kinds[index] === 'string' && /^(?:agents_md|environments|harness|subagent)\./.test(kinds[index])))
            return;
        if (!['image', 'localImage', 'input_image'].includes(String(p.type))) return;
        const src = record(p.source);
        const path = typeof p.path === 'string' ? p.path : typeof p.file_path === 'string' ? p.file_path : typeof src.path === 'string' ? src.path : null;
        if (path && path.length <= 4096 && !path.includes('\0')) { out.push({ path }); return; }
        const dataUrl = typeof p.image_url === 'string' ? p.image_url : typeof p.url === 'string' ? p.url : record(p.image_url).url;
        if (typeof dataUrl === 'string' && /^data:image\/[a-z0-9.+-]+;base64,/i.test(dataUrl)) {
            out.push({ dataUrl });
            return;
        }
        if (src.type === 'base64' && typeof src.data === 'string' && src.data) {
            const mime = typeof src.media_type === 'string' && /^image\/[a-z0-9.+-]+$/i.test(src.media_type) ? src.media_type : 'image/png';
            out.push({ base64: src.data, mime_type: mime });
        }
    });
    return out;
}
