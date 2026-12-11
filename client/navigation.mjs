export const projectsPerRoom = 6;

export function roomPage(total, requested = 0) {
  const count = Math.max(1, Math.ceil(total / projectsPerRoom));
  const page = Math.max(0, Math.min(count - 1, requested));
  return { page, count, start: page * projectsPerRoom, previous: page > 0, next: page < count - 1 };
}

export function findProjects(items, query = '', requested = 0) {
  const normalized = query.trim().toLocaleLowerCase();
  const matches = items.flatMap((item, index) => {
    const { project } = item;
    const haystack = [project.name, ...(project.repositories || []).map(repository => repository.name)].join(' ').toLocaleLowerCase();
    return !normalized || haystack.includes(normalized) ? [{ ...item, room: Math.floor(index / projectsPerRoom) + 1 }] : [];
  });
  const count = Math.max(1, Math.ceil(matches.length / 8));
  const page = Math.max(0, Math.min(count - 1, requested));
  return { total: matches.length, page, count, items: matches.slice(page * 8, page * 8 + 8) };
}
