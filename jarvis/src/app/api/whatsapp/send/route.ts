import { NextRequest, NextResponse } from 'next/server';

import http from 'node:http';
import https from 'node:https';
import { createHash, randomUUID } from 'node:crypto';
import { prisma } from '@/lib/db/queries';

const WHATSAPP_SERVER = process.env.WHATSAPP_SERVER_URL || 'http://localhost:3100';

// A lost acknowledgement must never cause an implicit transport retry.
function sendOnce(body: string): Promise<{ status: number; data: Record<string, any> }> {
  const url = new URL('/send', WHATSAPP_SERVER);
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method: 'POST', signal: AbortSignal.timeout(30000),
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, response => {
      let responseBody = '';
      response.setEncoding('utf8');
      response.on('data', chunk => { responseBody += chunk; });
      response.on('error', reject);
      response.on('end', () => {
        try { resolve({ status: response.statusCode ?? 502, data: JSON.parse(responseBody) }); }
        catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
    request.end(body);
  });
}

// POST /api/whatsapp/send - Send a WhatsApp message
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    // `number` is optional now: a `contact`/`name` lets the daemon resolve
    // the recipient from the user's real contact list.
    const { number, message } = body;
    const contact = body.contact ?? body.name ?? body.recipientName;

    if ((!number && !contact) || !message) {
      return NextResponse.json(
        {
          success: false,
          error: 'A recipient (contact name or phone number) and message are required'
        },
        { status: 400 }
      );
    }

    const key = req.headers.get('Idempotency-Key') || randomUUID();
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(key)) return NextResponse.json({ error: 'Invalid receipt ID' }, { status: 400 });
    const id = 'wa-' + key;
    const recipient = String(number || contact);
    const fingerprint = createHash('sha256').update(JSON.stringify(['whatsapp', number, contact, message])).digest('hex');
    try {
      await prisma.mailReceipt.create({ data: { id, channel: 'whatsapp', fingerprint, sender: 'Unknown', recipient, state: 'unconfirmed' } });
    } catch (error) {
      if ((error as { code?: string }).code !== 'P2002') throw error;
      const prior = await prisma.mailReceipt.findUniqueOrThrow({ where: { id } });
      if (prior.fingerprint !== fingerprint) return NextResponse.json({ error: 'Receipt belongs to another message' }, { status: 409 });
      if (prior.state !== 'accepted') return NextResponse.json({ success: false, receiptId: id,
        error: 'Delivery unconfirmed. Check the WhatsApp chat before sending again.' }, { status: 409 });
      return NextResponse.json({ success: true, receiptId: id, sender: prior.sender, recipient: prior.recipient, messageId: prior.messageId });
    }

    try {
      const { status, data } = await sendOnce(JSON.stringify({ number, name: contact, message }));
      if (data.state === 'rejected') {
        // The bridge checked readiness and recipient before calling sendMessage.
        await prisma.mailReceipt.delete({ where: { id } });
        return NextResponse.json(data, { status });
      }
      if (status >= 200 && status < 300 && data.success && data.messageId && data.messageId !== 'sent') {
        await prisma.mailReceipt.update({ where: { id }, data: { state: 'accepted', sender: data.sender || 'Unknown',
          recipient: data.chatId || recipient, messageId: data.messageId } });
        return NextResponse.json({ ...data, receiptId: id });
      }
    } catch { /* The bridge may already have sent the message. */ }
    return NextResponse.json({ success: false, receiptId: id, state: 'unconfirmed',
      error: 'Delivery unconfirmed. Check the WhatsApp chat before sending again.' }, { status: 502 });
  } catch (error) {
    console.error('[WhatsApp Send] Error:', error);
    return NextResponse.json(
      {
        success: false,
        error: 'Failed to send message',
        details: error instanceof Error ? error.message : String(error)
      },
      { status: 500 }
    );
  }
}
