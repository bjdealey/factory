// @ts-check
// Masks values that look like secrets before the guard writes a command to guard.log.

/** @type {[RegExp, string][]} */
const RULES = [
  // Known token formats.
  [/\bgh[pousr]_[A-Za-z0-9]{20,}/g, '[redacted]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, '[redacted]'],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}/g, '[redacted]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, '[redacted]'],
  [/\bA(?:KIA|SIA)[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, '[redacted]'],
  // Credentials in URLs, auth headers and flags.
  [/(\/\/[^\s:@/]+:)[^\s@/]+@/g, '$1[redacted]@'],
  [/\b(Bearer|Basic|token)(\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1$2[redacted]'],
  [
    /(--?(?:token|password|passwd|secret|api-?key|auth-token)(?:=|\s+))("[^"]*"|'[^']*'|[^\s'"]+)/gi,
    '$1[redacted]',
  ],
  // NAME=value where the name says it's secret.
  [
    /\b([A-Za-z0-9_]*(?:TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|CREDENTIALS?)[A-Za-z0-9_]*\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s'";&|]+)/gi,
    '$1[redacted]',
  ],
  // Long runs of mixed letters and digits: opaque keys of unknown formats.
  [/\b(?=[A-Za-z0-9+_-]*\d)(?=[A-Za-z0-9+_-]*[A-Za-z])[A-Za-z0-9+_-]{32,}={0,2}/g, '[redacted]'],
];

/**
 * @param {string} text
 * @returns {string}
 */
export function redact(text) {
  let out = String(text);
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}
