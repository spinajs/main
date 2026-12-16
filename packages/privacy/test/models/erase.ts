import { BelongsTo, ModelBase, Primary } from '@spinajs/orm';
import type { ModelBaseClass, SingleRelation, TableQueryBuilder } from '@spinajs/orm';

import { PersonalData } from '../../src/index.js';
import { Customer } from './graph.js';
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

@PersonalData.Model({ erase: 'delete' })
export class LetterPart extends ModelBase<LetterPart> {
  @Primary() public Id: number;
  public LetterId: number | null;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(RemoteLetter, 'LetterId', 'Id') public Letter: SingleRelation<RemoteLetter>;
}

/** Outward from a mail part, on the subject's connection. */
export class Stamp extends ModelBase<Stamp> {
  @Primary() public Id: number;
  @PersonalData({ category: 'other' }) public Code: string | null;
}

/** On a third connection, reached only through a RemoteLetter. */
export class MailPart extends ModelBase<MailPart> {
  @Primary() public Id: number;
  public MailId: number | null;
  public StampId: number | null;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(RemoteLetter, 'MailId', 'Id') public Mail: SingleRelation<RemoteLetter>;
  @BelongsTo(Stamp, 'StampId', 'Id') public Stamp: SingleRelation<Stamp>;
}

/** On the second connection; reached only through newsletters deleted on sqlite. */
export class RemoteTag extends ModelBase<RemoteTag> {
  @Primary() public Id: number;
  public NewsletterId: number | null;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(Newsletter, 'NewsletterId', 'Id') public Newsletter: SingleRelation<Newsletter>;
}

/** On the subject's connection, reached only through a RemoteTag: with it, the two connections cut each other's paths. */
export class TagNote extends ModelBase<TagNote> {
  @Primary() public Id: number;
  public TagId: number | null;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(RemoteTag, 'TagId', 'Id') public Tag: SingleRelation<RemoteTag>;
}

/** On the second connection, not personal: only its nullify write has keys. */
export class RemoteLabel extends ModelBase<RemoteLabel> {
  @Primary() public Id: number;
  public NewsletterId: number | null;
  @BelongsTo(Newsletter, 'NewsletterId', 'Id') public Newsletter: SingleRelation<Newsletter>;
}

export class LabelNote extends ModelBase<LabelNote> {
  @Primary() public Id: number;
  public LabelId: number | null;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(RemoteLabel, 'LabelId', 'Id') public Label: SingleRelation<RemoteLabel>;
}

/** On the second connection. */
export class RemoteNote extends ModelBase<RemoteNote> {
  @Primary() public Id: number;
  public UserId: number;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(User, 'UserId', 'Id') public Author: SingleRelation<User>;
}

/** On the second connection; a customer's only personal rows besides its notes. */
export class RemoteCustomerNote extends ModelBase<RemoteCustomerNote> {
  @Primary() public Id: number;
  public CustomerId: number;
  @PersonalData({ category: 'other' }) public Text: string | null;
  @BelongsTo(Customer, 'CustomerId', 'Id') public Customer: SingleRelation<Customer>;
}

export const ERASE_MODELS: ReadonlyMap<ModelBaseClass, string> = new Map<ModelBaseClass, string>([
  [NewsletterTag, 'newsletter_tags'],
  [RemoteCustomerNote, 'remote_customer_notes'],
  [NewsletterLink, 'newsletter_links'],
  [RemoteNote, 'remote_notes'],
  [RemoteLetter, 'remote_letters'],
  [LetterPart, 'letter_parts'],
  [RemoteTag, 'remote_tags'],
  [TagNote, 'tag_notes'],
  [RemoteLabel, 'remote_labels'],
  [LabelNote, 'label_notes'],
  [Stamp, 'stamps'],
  [MailPart, 'mail_parts'],
  [Alias, 'aliases'],
]);

export const REMOTE_MODELS: ReadonlySet<ModelBaseClass> = new Set<ModelBaseClass>([RemoteNote, RemoteLetter, RemoteTag, RemoteLabel, RemoteCustomerNote]);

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
  tag_notes: (t) => {
    t.int('TagId');
    t.text('Text');
  },
  label_notes: (t) => {
    t.int('LabelId');
    t.text('Text');
  },
  aliases: (t) => {
    t.int('UserId').notNull();
    t.text('Handle').notNull().unique();
  },
};

export const REMOTE_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  remote_labels: (t) => t.int('NewsletterId'),
  remote_tags: (t) => {
    t.int('NewsletterId');
    t.text('Text');
  },
  remote_notes: (t) => {
    t.int('UserId').notNull();
    t.text('Text');
  },
  remote_letters: (t) => {
    t.int('UserId').notNull();
    t.text('Subject');
  },
  remote_customer_notes: (t) => {
    t.int('CustomerId').notNull();
    t.text('Text');
  },
};

export const THIRD_TABLES: Readonly<Record<string, (t: TableQueryBuilder) => void>> = {
  mail_parts: (t) => {
    t.int('MailId');
    t.int('StampId');
    t.text('Text');
  },
};
