// The last four are the full-width forms of = + - @, which Excel can read the same way. A plain negative number runs
// nothing, and a database driver hands over a DECIMAL as text: with the prefix it would drop out of a sum.
const FORMULA_START = /^(?!-\d+(?:\.\d+)?$)[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/;

/** json2csv options from `templates.csv`; formulas are escaped when `escapeFormulas` is set or the caller forces it. */
export function parserOptions(config: Record<string, unknown> | undefined, forceEscape = false): Record<string, unknown> {
  const { escapeFormulas, ...options } = config ?? {};

  if (escapeFormulas === true || forceEscape) {
    const formatters = options.formatters as Record<string, (value: string) => string> | undefined;
    const format = formatters?.string ?? ((value: string) => `"${value.replace(/"/g, '""')}"`);

    // json2csv builds its header, object and symbol formatters from the string one
    options.formatters = { ...formatters, string: (value: string) => format(FORMULA_START.test(value) ? `'${value}` : value) };
  }

  return options;
}
