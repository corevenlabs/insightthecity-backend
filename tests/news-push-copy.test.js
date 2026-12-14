const { test } = require('node:test');
const assert = require('node:assert/strict');
const { conciseCopy } = require('../services/news-push-copy');
const langs = ['es', 'en', 'pt'];
const all = value => Object.fromEntries(langs.map(language => [language, { ...value }]));
const long = all({ title: 'Los números gigantes del 2027 llegan a las calles de Manhattan',
  body: 'Antes de iluminarse a medianoche en Año Nuevo, los cuatro dígitos del 2027 permanecerán durante seis días a nivel de calle en Manhattan.' });
const brief = {
  es: { title: 'Los números del 2027 llegan a Manhattan', body: 'Podrás verlos a nivel de calle durante seis días antes de Año Nuevo.' },
  en: { title: 'The 2027 numbers arrive in Manhattan', body: 'See them at street level for six days before New Year’s Eve.' },
  pt: { title: 'Os números de 2027 chegam a Manhattan', body: 'Veja os números na rua durante seis dias antes do Ano Novo.' },
};
test('short editorial copy needs no extra provider request', async () => {
  const input = all({ title: 'Metro: cambios de servicio', body: 'Consulta las rutas en la app.' });
  assert.deepEqual(await conciseCopy(input, () => assert.fail('Unneeded generation')), input);
});
test('long headlines become complete summaries in all three languages', async () => {
  let calls = 0;
  const copy = await conciseCopy(long, async source => { calls++; assert.deepEqual(source, long); return brief; });
  assert.equal(calls, 1);
  assert.deepEqual(copy, brief);
  assert.ok(Object.values(copy).every(value => [...value.title].length <= 50 && [...value.body].length <= 140));
});
test('a translation exceeding the limit also triggers rewriting', async () => {
  const input = all({ title: 'Noticia breve', body: 'Consulta la noticia.' });
  input.pt.title = 'Título longo '.repeat(10);
  const expected = all({ title: 'Noticia', body: 'Consulta la noticia.' });
  assert.deepEqual(await conciseCopy(input, async () => expected), expected);
});
test('provider failure preserves a short headline and only a whole first sentence', async () => {
  const input = all({ title: 'Noticia breve', body: 'La exposición abre hoy. ' + 'Detalles adicionales '.repeat(20) });
  const copy = await conciseCopy(input, async () => { throw Error('unavailable'); });
  for (const value of Object.values(copy)) assert.deepEqual(value, { title: 'Noticia breve', body: 'La exposición abre hoy.' });
});
test('invalid generated copy falls back without slicing a long sentence', async () => {
  for (const invalid of [
    all({ title: 'Texto '.repeat(20), body: 'Una oración.' }),
    all({ title: 'Noticia…', body: 'Una oración.' }),
    all({ title: 'Noticia', body: 'Una frase sin terminar' }),
    all({ title: '<b>Noticia</b>', body: 'Una oración.' }),
    all({ title: 'Noticia', body: 'Texto '.repeat(40) + '.' }),
    all({ title: 'Noticia', body: 'Primera línea.\nSegunda línea.' }),
    {}, null,
  ]) {
    const input = all({ title: 'Titular largo '.repeat(10), body: 'Una oración muy extensa '.repeat(30) + '.' });
    const copy = await conciseCopy(input, async () => invalid);
    assert.equal(copy.es.title, 'Novedades de Nueva York');
    assert.equal(copy.es.body, 'Descubre los detalles de esta noticia en la app.');
    assert.ok(Object.values(copy).every(value => !value.title.includes('…') && !value.body.includes('…')));
  }
});
test('invented dates and prices are rejected', async () => {
  const invalid = structuredClone(brief);
  invalid.es.body = 'Visítalos el 31 por $20.';
  assert.notDeepEqual(await conciseCopy(long, async () => invalid), invalid);
});
test('unicode limits count characters rather than UTF-16 units', async () => {
  const input = all({ title: '𐐀'.repeat(50), body: 'Una oración.' });
  assert.deepEqual(await conciseCopy(input, () => assert.fail('Unneeded generation')), input);
});
test('production writer requests structured editorial copy without account data', async () => {
  const id = require.resolve('../config/openai');
  const previous = require.cache[id];
  require.cache[id] = { id, filename: id, loaded: true, exports: { responses: { create: async (request, options) => {
    assert.equal(request.store, false);
    assert.deepEqual(JSON.parse(request.input), long);
    assert.equal(request.text.format.strict, true);
    assert.deepEqual(request.text.format.schema.required, langs);
    assert.equal(options.maxRetries, 0);
    assert.equal(options.timeout, 8000);
    return { status: 'completed', output_text: JSON.stringify(brief) };
  } } } };
  try { assert.deepEqual(await conciseCopy(long), brief); }
  finally { if (previous) require.cache[id] = previous; else delete require.cache[id]; }
});
