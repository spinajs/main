import { BelongsTo, ModelBase, Primary } from '@spinajs/orm';
import type { ModelBaseClass, SingleRelation, TableQueryBuilder } from '@spinajs/orm';

import { PersonalData } from '../../src/index.js';
import { Newsletter, User } from './shop.js';

// No @Model here: the erasure tests mount these through support/db.ts.

export class NewsletterTag extends ModelBase<NewsletterTag> {
  @Primary() public Id: number;
  public NewsletterId: number | null;
  public Label: string;
  @BelongsTo(Newsletter, 'NewsletterId', 'Id') public Newsletter: SingleRelation<Newsletter>;
}

/** A NOT NULL key into the deleted newsletters: the plan blocks. */
export class NewsletterLink extends ModelBase<NewsletterLink> {
  @Primary() public Id: number;
  public NewsletterId: number;
  @BelongsTo(Newsletter, 'NewsletterId', 'Id') public Newsletter: SingleRelation<Newsletter>;
}

/** Several rows per user under a unique erased value: one statement per row. */
export class Alias extends ModelBase<Alias> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'contact', erasedValue: 'unique' }) public Handle: string;
  @BelongsTo(User, 'UserId', 'Id') public Owner: SingleRelation<User>;
}

/** Deleted on the second connection; the only path from a user to their letter parts. */
@PersonalData.Model({ erase: 'delete' })
export class RemoteLetter extends ModelBase<RemoteLetter> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'other' }) public Subject: string | null;
  @BelongsTo(User, 'UserId', 'Id') public Author: SingleRelation<User>;
}

export class LetterPart extends ModelBase<LetterPart> {
  @Primary() public Id: number;
  public LetterId: number | null;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(RemoteLetter, 'LetterId', 'Id') public Letter: SingleRelation<RemoteLetter>;
}

/** Deleted on the second connection; the only path from a user to their mail parts. */
@PersonalData.Model({ erase: 'delete' })
export class RemoteMail extends ModelBase<RemoteMail> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'other' }) public Subject: string | null;
  @BelongsTo(User, 'UserId', 'Id') public Author: SingleRelation<User>;
}

/** Outward from a mail part, on the subject's connection. */
export class Stamp extends ModelBase<Stamp> {
  @Primary() public Id: number;
  @PersonalData({ category: 'other' }) public Code: string | null;
}

/** On a third connection. */
export class MailPart extends ModelBase<MailPart> {
  @Primary() public Id: number;
  public MailId: number | null;
  public StampId: number | null;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(RemoteMail, 'MailId', 'Id') public Mail: SingleRelation<RemoteMail>;
  @BelongsTo(Stamp, 'StampId', 'Id') public Stamp: SingleRelation<Stamp>;
}

/** On the second connection. */
export class RemoteNote extends ModelBase<RemoteNote> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(User, 'UserId', 'Id') public Author: SingleRelation<User>;
}

export const ERASE_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([
  [NewsletterTag, 'newsletter_tags'],
  [NewsletterLink, 'newsletter_links'],
  [RemoteNote, 'remote_notes'],
  [RemoteLetter, 'remote_letters'],
  [LetterPart, 'letter_parts'],
  [RemoteMail, 'remote_mails'],
  [Stamp, 'stamps'],
  [MailPart, 'mail_parts'],
  [Alias, 'aliases'],
]);

export const REMOTE_MODELS: ReadonlySet<ModelBaseClass> = new Set<ModelBaseClass>([RemoteNote, RemoteLetter, RemoteMail]);

/** On the connection `third`, which only a boot that configures it has. */
export const THIRD_MODELS: ReadonlySet<ModelBaseClass> = new Set<ModelBaseClass>([MailPart]);

export const ERASE_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  newsletter_tags: (t) => {
    t.int('NewsletterId');
    t.text('Label').notNull();
  },
  newsletter_links: (t) => t.int('NewsletterId').notNull(),
  letter_parts: (t) => {
    t.int('LetterId');
    t.text('Text');
  },
  stamps: (t) => t.text('Code'),
  aliases: (t) => {
    t.int('UserId').notNull();
    t.text('Handle').notNull().unique();
  },
};

export const REMOTE_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  remote_notes: (t) => {
    t.int('UserId').notNull();
    t.text('Text');
  },
  remote_letters: (t) => {
    t.int('UserId').notNull();
    t.text('Subject');
  },
  remote_mails: (t) => {
    t.int('UserId').notNull();
    t.text('Subject');
  },
};

export const THIRD_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  mail_parts: (t) => {
    t.int('MailId');
    t.int('StampId');
    t.text('Text');
  },
};
