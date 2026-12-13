import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { AppConfig, resolveEmailMode } from '../config.js';
import { EmailMode } from '../types.js';

export interface EmailSendResult {
  provider: EmailMode;
  status: 'SENT' | 'PREVIEW' | 'FAILED' | 'SKIPPED';
  errorMessage: string | null;
  previewPath: string | null;
}

export async function sendEmailAlert(
  config: AppConfig,
  recipients: string[],
  subject: string,
  html: string,
  text: string
): Promise<EmailSendResult> {
  const mode = resolveEmailMode(config);
  const cleanRecipients = recipients.map((e) => e.trim()).filter((e) => e.includes('@'));

  if (mode !== 'preview' && cleanRecipients.length === 0) {
    return {
      provider: mode,
      status: 'SKIPPED',
      errorMessage: 'Chưa cấu hình email người nhận trong Cài đặt.',
      previewPath: null,
    };
  }

  if (mode === 'resend') {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.resendApiKey.trim()}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: config.resendFrom,
          to: cleanRecipients,
          subject,
          html,
          text,
        }),
        signal: AbortSignal.timeout(12_000),
      });

      if (!res.ok) {
        const errBody = await res.text();
        return {
          provider: 'resend',
          status: 'FAILED',
          errorMessage: `Resend HTTP ${res.status}: ${errBody.slice(0, 200)}`,
          previewPath: null,
        };
      }

      return { provider: 'resend', status: 'SENT', errorMessage: null, previewPath: null };
    } catch (err) {
      return {
        provider: 'resend',
        status: 'FAILED',
        errorMessage: err instanceof Error ? err.message : String(err),
        previewPath: null,
      };
    }
  }

  if (mode === 'gmail_smtp') {
    try {
      const transporter = nodemailer.createTransport({
        host: config.smtpHost,
        port: config.smtpPort,
        secure: config.smtpPort === 465,
        auth: {
          user: config.smtpUser.trim(),
          pass: config.smtpPass.trim(),
        },
      });

      await transporter.sendMail({
        from: config.smtpFrom,
        to: cleanRecipients.join(', '),
        subject,
        html,
        text,
      });

      return { provider: 'gmail_smtp', status: 'SENT', errorMessage: null, previewPath: null };
    } catch (err) {
      return {
        provider: 'gmail_smtp',
        status: 'FAILED',
        errorMessage: err instanceof Error ? err.message : String(err),
        previewPath: null,
      };
    }
  }

  // Safe local preview fallback when no SMTP / Resend key is configured yet
  try {
    fs.mkdirSync(config.previewDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filePath = path.join(config.previewDir, `alert_${stamp}.html`);
    fs.writeFileSync(filePath, html, 'utf8');
    return {
      provider: 'preview',
      status: 'PREVIEW',
      errorMessage: null,
      previewPath: filePath,
    };
  } catch (err) {
    return {
      provider: 'preview',
      status: 'FAILED',
      errorMessage: err instanceof Error ? err.message : String(err),
      previewPath: null,
    };
  }
}

export async function sendExpoPushAlert(
  tokens: string[],
  title: string,
  body: string,
  data: Record<string, unknown> = {}
): Promise<void> {
  const validTokens = tokens.filter((t) => t.startsWith('ExponentPushToken[') || t.startsWith('ExpoPushToken['));
  if (validTokens.length === 0) return;

  try {
    await fetch('https://exp.host/--/api/v2/push/send', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(
        validTokens.map((to) => ({
          to,
          sound: 'default',
          title,
          body,
          data,
        }))
      ),
      signal: AbortSignal.timeout(8_000),
    });
  } catch {
    // Non-blocking best-effort push delivery
  }
}
