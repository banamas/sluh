// Spoken category words (ru / kk / en) -> POI category. Mirrors backend app/services/vocabulary.py.
export const CATEGORY_WORDS: Record<string, string[]> = {
  university: ['университет', 'университета', 'университету', 'универ', 'вуз', 'университетке', 'университетті', 'university', 'uni'],
  college: ['колледж', 'колледжа', 'колледжге', 'college'],
  school: ['школа', 'школу', 'школы', 'мектеп', 'мектепке', 'school'],
  pharmacy: ['аптека', 'аптеку', 'аптеки', 'аптеке', 'аптечный', 'дәріхана', 'дәріханаға', 'дәріхананы', 'pharmacy', 'drugstore', 'chemist'],
  shop: ['магазин', 'магазина', 'магазинчик', 'продуктовый', 'дүкен', 'дүкенге', 'дүкенді', 'shop', 'store', 'grocery'],
  supermarket: ['супермаркет', 'торговый центр', 'тц', 'сауда орталығы', 'supermarket', 'mall'],
  bus_stop: ['остановка', 'остановку', 'остановки', 'остановке', 'аялдама', 'аялдамаға', 'bus stop', 'stop'],
  clinic: ['поликлиника', 'поликлинику', 'больница', 'больницу', 'клиника', 'клинику', 'емхана', 'емханаға', 'аурухана', 'clinic', 'hospital'],
  bank: ['банк', 'банке', 'банкке', 'bank'],
  atm: ['банкомат', 'банкомата', 'atm', 'cash machine'],
  cafe: ['кафе', 'кофейня', 'кофейню', 'столовая', 'столовую', 'кафеге', 'cafe', 'coffee'],
  restaurant: ['ресторан', 'мейрамхана', 'restaurant'],
  post_office: ['почта', 'почту', 'пошта', 'post office'],
  library: ['библиотека', 'библиотеку', 'кітапхана', 'library'],
  toilets: ['туалет', 'дәретхана', 'toilet', 'restroom'],
  police: ['полиция', 'полицию', 'police'],
  government: ['акимат', 'әкімдік', 'city hall'],
  public_service: ['цон', 'центр обслуживания населения', 'халыққа қызмет көрсету орталығы', 'public service centre'],
  community_centre: ['дворец', 'дворца', 'дворец культуры', 'дом культуры', 'сарайы', 'мәдениет үйі', 'palace', 'community centre'],
  bus_station: ['автовокзал', 'автовокзала', 'автовокзалға', 'bus station'],
  station: ['вокзал', 'вокзала', 'жд вокзал', 'железнодорожный вокзал', 'темір жол вокзалы', 'railway station', 'train station'],
};

const WORD_TO_CATEGORY: [string, string][] = Object.entries(CATEGORY_WORDS)
  .flatMap(([cat, words]) => words.map((w) => [w, cat] as [string, string]))
  .sort((a, b) => b[0].length - a[0].length);

export function categoryFor(text: string): string | null {
  const t = ` ${normalize(text)} `;
  for (const [w, cat] of WORD_TO_CATEGORY) if (t.includes(` ${w} `)) return cat;
  return null;
}

export function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[.,!?;:«»"“”()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
