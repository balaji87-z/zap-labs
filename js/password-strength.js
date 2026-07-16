export function calculatePasswordStrength(password) {
  if (!password) return { score: 0, label: '', color: '' };

  let score = 0;

  // Length scoring
  if (password.length >= 8) score += 1;
  if (password.length >= 12) score += 1;
  if (password.length >= 16) score += 1;

  // Character diversity
  if (/[a-z]/.test(password)) score += 1;
  if (/[A-Z]/.test(password)) score += 1;
  if (/[0-9]/.test(password)) score += 1;
  if (/[^a-zA-Z0-9]/.test(password)) score += 1;

  // Penalties
  if (/(.)\1{2,}/.test(password)) score -= 1; // Repeated chars
  if (/^[a-zA-Z]+$/.test(password)) score -= 1; // Letters only
  if (/^[0-9]+$/.test(password)) score -= 1; // Numbers only

  // Common passwords check
  const common = ['password', '123456', 'qwerty', 'admin', 'letmein', 'welcome', 'monkey'];
  if (common.includes(password.toLowerCase())) score = 0;

  // Sequential check
  if (/abc|bcd|cde|def|efg|fgh|ghi|hij|ijk|jkl|klm|lmn|mno|nop|opq|pqr|qrs|rst|stu|tuv|uvw|vwx|wxy|xyz/i.test(password)) {
    score -= 1;
  }

  // Clamp score
  score = Math.max(0, Math.min(4, score));

  const levels = [
    { label: 'Very Weak', color: '#ff4444' },
    { label: 'Weak', color: '#ff6644' },
    { label: 'Fair', color: '#ffaa00' },
    { label: 'Good', color: '#aaff00' },
    { label: 'Strong', color: '#44ff44' },
  ];

  return {
    score,
    label: levels[score].label,
    color: levels[score].color,
    percentage: (score / 4) * 100,
  };
}
