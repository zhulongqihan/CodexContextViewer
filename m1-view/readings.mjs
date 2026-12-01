const tokenAbbreviation = new Intl.NumberFormat('en', {notation:'compact', maximumSignificantDigits:3});

export const compactTokens = value => tokenAbbreviation.format(value);

const currencyFormatters = new Map();

function escapeReading(value) {
  return String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
}

export function precisionReading(short, exact) {
  if (short === exact) return `<span class="ccv-value">${escapeReading(short)}</span>`;
  return `<details class="ccv-precision"><summary title="${escapeReading(exact)}">${escapeReading(short)}</summary><div class="ccv-value">${escapeReading(exact)}</div></details>`;
}

export function usdReading(value, locale, compact = true) {
  if (!currencyFormatters.has(locale)) {
    const usd = {style:'currency', currency:'USD'};
    currencyFormatters.set(locale, {
      exact:new Intl.NumberFormat(locale, {...usd, currencyDisplay:'code', maximumFractionDigits:12}),
      unrounded:new Intl.NumberFormat(locale, {...usd, currencyDisplay:'narrowSymbol', maximumFractionDigits:12}),
      short:new Intl.NumberFormat(locale, {...usd, currencyDisplay:'narrowSymbol', maximumFractionDigits:2}),
    });
  }
  const f = currencyFormatters.get(locale);
  const exact = f.exact.format(value);
  if (!compact) return `<span class="ccv-value">${escapeReading(exact)}</span>`;
  const short = value > 0 && value < .01 ? '<' + f.short.format(.01) : f.short.format(value);
  if (short === f.unrounded.format(value)) return `<span class="ccv-value" title="${escapeReading(exact)}">${escapeReading(short)}</span>`;
  return precisionReading(short, exact);
}
