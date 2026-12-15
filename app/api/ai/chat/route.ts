import Anthropic from '@anthropic-ai/sdk';
import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { getBearerToken, verifyAccessToken, type AuthedUser } from '@/lib/server-auth';
import {
  AI_DAILY_LIMIT_PER_USER,
  AI_MAX_HISTORY,
  AI_MAX_MESSAGE_CHARS,
  AI_MAX_TOOL_ROUNDS,
  AI_MODEL,
  AI_MONTHLY_BUDGET_USD,
  AI_TOOLS,
  SYSTEM_PROMPT,
  addClusterPrices,
  addUsage,
  emptyUsage,
  estimateCostUsd,
  runTool,
  startOfMonthJakartaIso,
  startOfTodayJakartaIso,
  type OutletCandidate,
  type ToolRun,
  type UsageTotals,
} from '@/lib/ai-assistant';

export const runtime = 'nodejs';
export const maxDuration = 60;

type ChatMessage = { role: 'user' | 'assistant'; content: string };

/** Validasi & rapikan riwayat percakapan dari browser. */
function parseMessages(body: unknown): ChatMessage[] | null {
  const raw = (body as { messages?: unknown })?.messages;
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const msgs: ChatMessage[] = [];
  for (const m of raw.slice(-AI_MAX_HISTORY)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') return null;
    const content = m.content.trim().slice(0, AI_MAX_MESSAGE_CHARS);
    if (content) msgs.push({ role: m.role, content });
  }
  // Pesan pertama harus dari user, pesan terakhir harus dari user
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return null;
  return msgs;
}

async function writeLog(entry: {
  user: AuthedUser;
  question: string;
  outletNio?: string | null;
  tools?: { name: string; input: unknown; ok: boolean }[];
  usage?: UsageTotals;
  cost?: number;
  status: 'ok' | 'error' | 'limited';
  error?: string;
}) {
  const { error } = await supabaseAdmin.from('ai_activity_log').insert({
    user_id: entry.user.id,
    user_email: entry.user.email,
    question: entry.question.slice(0, 1000),
    outlet_nio: entry.outletNio ?? null,
    tools: entry.tools ?? [],
    model: AI_MODEL,
    input_tokens: (entry.usage?.input_tokens ?? 0) + (entry.usage?.cache_creation_input_tokens ?? 0) + (entry.usage?.cache_read_input_tokens ?? 0),
    output_tokens: entry.usage?.output_tokens ?? 0,
    cost_usd: entry.cost ?? 0,
    status: entry.status,
    error: entry.error?.slice(0, 500) ?? null,
  });
  if (error) console.error('ai_activity_log insert failed:', error.message);
}

export async function POST(request: Request) {
  // 1. Hanya marketing & super_admin yang login
  const auth = await verifyAccessToken(getBearerToken(request), ['marketing', 'super_admin']);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const user = auth.user;

  if (!process.env.ANTHROPIC_API_KEY) {
    return NextResponse.json({ error: 'AI belum dikonfigurasi (ANTHROPIC_API_KEY belum diisi).' }, { status: 500 });
  }

  const body = await request.json().catch(() => null);
  const history = parseMessages(body);
  if (!history) return NextResponse.json({ error: 'Format pesan tidak valid.' }, { status: 400 });
  const question = history[history.length - 1].content;

  // 2. Kuota harian per pengguna & anggaran bulanan
  const [{ count: usedToday, error: e1 }, { data: monthRows, error: e2 }] = await Promise.all([
    supabaseAdmin
      .from('ai_activity_log')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', user.id)
      .in('status', ['ok', 'error'])
      .gte('created_at', startOfTodayJakartaIso()),
    supabaseAdmin.from('ai_activity_log').select('cost_usd').gte('created_at', startOfMonthJakartaIso()),
  ]);
  if (e1 || e2) {
    return NextResponse.json({ error: 'Gagal memeriksa kuota AI. Coba lagi sebentar.' }, { status: 500 });
  }
  const monthCost = (monthRows ?? []).reduce((s, r) => s + Number(r.cost_usd || 0), 0);

  if ((usedToday ?? 0) >= AI_DAILY_LIMIT_PER_USER) {
    await writeLog({ user, question, status: 'limited', error: 'daily limit' });
    return NextResponse.json(
      { error: `Kuota hari ini sudah habis (${AI_DAILY_LIMIT_PER_USER} pertanyaan). Silakan coba lagi besok.` },
      { status: 429 }
    );
  }
  if (monthCost >= AI_MONTHLY_BUDGET_USD) {
    await writeLog({ user, question, status: 'limited', error: 'monthly budget' });
    return NextResponse.json(
      { error: 'Anggaran AI bulan ini sudah habis. Hubungi super admin.' },
      { status: 429 }
    );
  }

  // 3. Percakapan dengan Claude + alat
  const client = new Anthropic();
  const messages: Anthropic.MessageParam[] = history.map((m) => ({ role: m.role, content: m.content }));
  const usage = emptyUsage();
  const toolRuns: ToolRun[] = [];
  let reply = '';

  try {
    for (let round = 0; round <= AI_MAX_TOOL_ROUNDS; round++) {
      const response = await client.messages.create({
        model: AI_MODEL,
        max_tokens: 4096,
        system: SYSTEM_PROMPT,
        tools: AI_TOOLS,
        // Batas putaran tercapai: paksa jawab tanpa memanggil alat lagi
        tool_choice: round === AI_MAX_TOOL_ROUNDS ? { type: 'none' } : { type: 'auto' },
        output_config: { effort: 'medium' },
        messages,
      });
      addUsage(usage, response.usage);

      const text = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join('\n')
        .trim();

      if (response.stop_reason === 'refusal') {
        reply = 'Maaf, permintaan ini tidak dapat saya proses. Coba ajukan pertanyaan dengan cara lain.';
        break;
      }

      const toolUses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
      if (response.stop_reason !== 'tool_use' || toolUses.length === 0) {
        reply = text || 'Maaf, saya belum bisa memberikan jawaban. Coba ulangi pertanyaannya.';
        break;
      }
      if (response.stop_reason === 'tool_use' && round === AI_MAX_TOOL_ROUNDS) {
        reply = text || 'Maaf, pertanyaan ini terlalu rumit untuk diproses sekaligus. Coba lebih spesifik.';
        break;
      }

      messages.push({ role: 'assistant', content: response.content });
      const results: Anthropic.ToolResultBlockParam[] = [];
      for (const tu of toolUses) {
        const run = await runTool(tu.name, tu.input);
        toolRuns.push(run);
        results.push({ type: 'tool_result', tool_use_id: tu.id, content: run.resultText, is_error: !run.ok });
      }
      messages.push({ role: 'user', content: results });
    }
  } catch (err) {
    const cost = estimateCostUsd(AI_MODEL, usage);
    let msg = 'Layanan AI sedang bermasalah. Coba lagi sebentar.';
    if (err instanceof Anthropic.RateLimitError) msg = 'Layanan AI sedang sibuk. Coba lagi dalam 1 menit.';
    else if (err instanceof Anthropic.AuthenticationError) msg = 'API key AI tidak valid. Hubungi super admin.';
    const detail = err instanceof Anthropic.APIError ? `${err.status} ${err.message}` : String(err);
    console.error('AI chat error:', detail);
    await writeLog({
      user, question, usage, cost, status: 'error', error: detail,
      tools: toolRuns.map((t) => ({ name: t.name, input: t.input, ok: t.ok })),
    });
    return NextResponse.json({ error: msg }, { status: 502 });
  }

  // 4. Data untuk ditampilkan langsung dari database (bukan ketikan AI)
  const lastAnalysis = [...toolRuns].reverse().find((t) => t.name === 'analisis_peluang_outlet' && t.ok)?.analysis;
  const lastSearch = [...toolRuns].reverse().find((t) => t.name === 'cari_outlet' && t.ok)?.outlets;
  const lastPeta = [...toolRuns].reverse().find((t) => t.name === 'outlet_terbanyak_barang' && t.ok)?.peta;
  const pilihanOutlet: OutletCandidate[] | undefined =
    !lastAnalysis && !lastPeta && lastSearch && lastSearch.length > 1 ? lastSearch : undefined;
  const outletNio = (lastAnalysis?.outlet as { nio_dasar?: string } | undefined)?.nio_dasar ?? null;

  const cost = estimateCostUsd(AI_MODEL, usage);
  await writeLog({
    user, question, outletNio, usage, cost, status: 'ok',
    tools: toolRuns.map((t) => ({ name: t.name, input: t.input, ok: t.ok })),
  });

  return NextResponse.json({
    reply,
    analisis: lastAnalysis ? await addClusterPrices(lastAnalysis) : null,
    pilihan_outlet: pilihanOutlet ?? null,
    peta_outlet: lastPeta ?? null,
    kuota: { terpakai_hari_ini: (usedToday ?? 0) + 1, batas_harian: AI_DAILY_LIMIT_PER_USER },
  });
}
