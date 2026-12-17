// The HTML body of the account mails, in the colours of the site, plus the plain-text version of
// the same message. Every mail is the same shape: a heading, a sentence, one button, and a line
// saying how long the link lives and what to do if it was not you.
//
// Mail HTML is not web HTML: Gmail, Outlook and Apple Mail strip <style> blocks and most modern
// CSS, so this uses tables for layout and style attributes for everything else - the one place in
// this project where inline styles are correct. The page's Content-Security-Policy does not apply
// to mail.
//
// The text version is not a fallback nobody reads: some clients show it, and a mail with no text
// part is far more likely to be filed as spam. Both carry the same link.

export interface ActionMail {
  // The <h1> of the mail and, as a sentence, the first line of the text version.
  heading: string;
  // One or two sentences before the button.
  intro: string;
  buttonLabel: string;
  url: string;
  // How long the link works and what happens if it is ignored.
  note: string;
}

// The site's accent and ink, kept in step with client/src/styles.css (the light palette: a mail
// is read on whatever background the client chooses, so it does not follow the site's dark theme).
const ACCENT = '#2f5bd0';
const INK = '#15171c';
const INK_SOFT = '#3c424d';
const MUTED = '#6e7681';
const PAPER = '#f4f3ef';
const SURFACE = '#ffffff';
const LINE = '#e7e3dc';
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

// Mail clients show this under the subject in the inbox list, so it says something useful instead
// of the first words of the heading. Hidden in the body itself.
const preheader = (text: string) =>
  `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${escapeHtml(text)}</div>`;

// Mail bodies carry no user-written text today, but a name or a title could be added later: escape
// everything that goes into the HTML, so it can never become markup.
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// The word mark, drawn with a table cell rather than an image: no attachment, no external request
// (which many clients block by default), and it cannot fail to load.
const logo = () => `
      <tr>
        <td style="padding:0 0 24px">
          <table role="presentation" cellpadding="0" cellspacing="0" border="0">
            <tr>
              <td style="background:${ACCENT};border-radius:8px;width:30px;height:30px;text-align:center;
                vertical-align:middle;color:#ffffff;font:700 15px/30px ${FONT}">P</td>
              <td style="padding-left:10px;font:600 18px/30px Georgia,'Times New Roman',serif;color:${INK}">Posts</td>
            </tr>
          </table>
        </td>
      </tr>`;

export function renderActionMail({ heading, intro, buttonLabel, url, note }: ActionMail): { text: string; html: string } {
  const text = [
    heading,
    '',
    intro,
    '',
    url,
    '',
    note,
    '',
    '— Posts, a blog with an AI agent over its own posts',
  ].join('\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background:${PAPER};color:${INK};font-family:${FONT}">
${preheader(intro)}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAPER}">
  <tr>
    <td align="center" style="padding:32px 16px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
        style="max-width:560px;width:100%">
        ${logo()}
        <tr>
          <td style="background:${SURFACE};border:1px solid ${LINE};border-radius:14px;padding:32px">
            <h1 style="margin:0 0 16px;font:600 24px/1.25 Georgia,'Times New Roman',serif;color:${INK}">
              ${escapeHtml(heading)}
            </h1>
            <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:${INK_SOFT}">
              ${escapeHtml(intro)}
            </p>
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="background:${ACCENT};border-radius:8px">
                  <a href="${escapeHtml(url)}"
                    style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;
                      color:#ffffff;text-decoration:none">${escapeHtml(buttonLabel)}</a>
                </td>
              </tr>
            </table>
            <p style="margin:24px 0 0;font-size:13px;line-height:1.6;color:${MUTED}">
              ${escapeHtml(note)}
            </p>
            <p style="margin:16px 0 0;font-size:12px;line-height:1.6;color:${MUTED}">
              If the button does not work, copy this address into your browser:<br>
              <a href="${escapeHtml(url)}" style="color:${ACCENT};word-break:break-all">${escapeHtml(url)}</a>
            </p>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 8px 0;font-size:12px;line-height:1.6;color:${MUTED}">
            Posts — a blog with an AI agent over its own posts.
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

  return { text, html };
}
