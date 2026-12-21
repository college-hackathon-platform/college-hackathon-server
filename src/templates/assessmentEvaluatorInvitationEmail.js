function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString();
}

function assessmentEvaluatorInvitationEmail({ evaluatorName, assessment, expiresAt, invitationUrl, platformName, inviterName }) {
  const safeName = escapeHtml(evaluatorName || 'Evaluator');
  const safeAssessment = escapeHtml(assessment.title);
  const safeInviter = escapeHtml(inviterName || platformName);
  const expiryDate = formatDate(expiresAt);

  const subject = `Invitation to Evaluate — ${assessment.title}`;
  const html = `
  <div style="margin:0;background:#f1f5f9;padding:32px 12px;font-family:Arial,sans-serif;color:#0f172a">
    <div style="max-width:620px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #e2e8f0">
      <div style="background:#0f172a;padding:24px 32px;color:#ffffff"><strong style="font-size:20px">${escapeHtml(platformName)}</strong></div>
      <div style="padding:32px">
        <h1 style="font-size:24px;margin:0 0 16px">Assessment evaluator invitation</h1>
        <p style="line-height:1.6">Hello ${safeName},</p>
        <p style="line-height:1.6">You have been invited by <strong>${safeInviter}</strong> to review and evaluate student submissions for the assessment <strong>${safeAssessment}</strong>.</p>
        <p style="line-height:1.6">As an evaluator, you will be able to read submitted descriptive answers and award marks with feedback. Objective questions are graded automatically and do not require your input.</p>
        <div style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:18px;margin:20px 0">
          <strong style="display:block;margin-bottom:10px">Invitation details</strong>
          <div style="line-height:1.8;font-size:14px">
            <div><strong>Assessment:</strong> ${safeAssessment}</div>
            <div><strong>Invited by:</strong> ${safeInviter}</div>
            ${expiryDate ? `<div><strong>Invitation expires:</strong> ${escapeHtml(expiryDate)}</div>` : ''}
          </div>
        </div>
        <div style="text-align:center;margin:28px 0">
          <a href="${escapeHtml(invitationUrl)}" style="display:inline-block;background:#2563eb;color:#ffffff;text-decoration:none;padding:13px 22px;border-radius:8px;font-weight:bold">Accept Invitation</a>
        </div>
        <p style="font-size:13px;line-height:1.6;color:#475569">If the button does not work, copy this secure link into your browser:</p>
        <p style="font-size:12px;line-break:anywhere"><a href="${escapeHtml(invitationUrl)}" style="color:#2563eb">${escapeHtml(invitationUrl)}</a></p>
        <p style="font-size:12px;line-height:1.6;color:#64748b">This invitation is intended specifically for you. Do not share the link with others. Student answers, answer keys and private assessment data are never included in this email.</p>
        <p style="line-height:1.6;margin-top:24px">Regards,<br><strong>${escapeHtml(platformName)} Administration Team</strong></p>
      </div>
    </div>
  </div>`;

  return { subject, html };
}

module.exports = { assessmentEvaluatorInvitationEmail };
