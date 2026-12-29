/** The facts a page states about itself for search engines (schema.org, JSON-LD). */
export function linkedData(html: string): any[] {
  return [...html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)].flatMap(m => {
    try {
      const json = JSON.parse(m[1]!);
      return json['@graph'] ?? [json];
    } catch {
      return [];
    }
  });
}
export const isType = (node: any, type: string) => [node?.['@type']].flat().includes(type);

/** The addresses in a sitemap. */
export const locations = (xml: string) => [...xml.matchAll(/<loc>\s*(.*?)\s*<\/loc>/g)].map(m => m[1]!.replaceAll('&amp;', '&'));
