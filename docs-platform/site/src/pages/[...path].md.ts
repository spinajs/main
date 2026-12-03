import type { APIRoute, GetStaticPaths, InferGetStaticPropsType } from 'astro';
import { getCollection } from 'astro:content';

const MARKDOWN_EXTENSION = '.md';

export const getStaticPaths = (async () => {
  const entries = await getCollection('raw');
  return entries.map((entry) => ({ params: { path: entry.id.slice(0, -MARKDOWN_EXTENSION.length) }, props: { markdown: entry.body ?? '' } }));
}) satisfies GetStaticPaths;

type Props = InferGetStaticPropsType<typeof getStaticPaths>;

export const GET: APIRoute<Props> = ({ props }) => new Response(props.markdown, { headers: { 'Content-Type': 'text/markdown; charset=utf-8' } });
