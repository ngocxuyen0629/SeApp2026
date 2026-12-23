/** A single query stays ordinary text. Numbered quoted queries are parsed by the search API. */
export function formatSearchQueries(queries: string[]): string {
  if (queries.length <= 1) return queries[0] ?? ''
  return queries.map((query, index) => `Q${index + 1} ${JSON.stringify(query)}`).join('\n')
}

export function isQuerySet(query: string): boolean {
  return /^Q\d+\s*"/i.test(query.trim())
}
