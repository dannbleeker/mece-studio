// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDoc } from '@/domain/factory';
import { en } from '@/i18n/locales/en';
import { TreeGallery } from './TreeGallery';

afterEach(cleanup);

describe('TreeGallery', () => {
  const empty = en.start.reviewGalleryEmpty;

  it('blames the search, not the library, when a query hides every tree', () => {
    const doc = createDoc('Why is profit down?', 0);
    const docs = [{ entry: { id: doc.id, name: 'x' }, doc }];
    render(<TreeGallery docs={docs} query="zebra" emptyMessage={empty} onOpen={vi.fn()} />);
    expect(screen.getByText(en.start.noMatches({ query: 'zebra' }))).toBeTruthy();
  });

  it('says the section is empty when there is nothing to search', () => {
    render(<TreeGallery docs={[]} query="zebra" emptyMessage={empty} onOpen={vi.fn()} />);
    expect(screen.getByText(empty)).toBeTruthy();
  });
});
