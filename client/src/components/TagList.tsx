import { Link } from 'react-router-dom';

interface TagListProps {
  tags: string[] | undefined;
  active?: string;
}

// A post's tags as links that filter the posts list (/?tag=…). `active` highlights the current one.
export default function TagList({ tags, active }: TagListProps) {
  if (!tags?.length) return null;
  return (
    <ul className="tags">
      {tags.map((tag) => (
        <li key={tag}>
          <Link
            to={`/?tag=${encodeURIComponent(tag)}`}
            className={tag === active ? 'tag active' : 'tag'}
            aria-current={tag === active ? 'true' : undefined}
          >
            #{tag}
          </Link>
        </li>
      ))}
    </ul>
  );
}
