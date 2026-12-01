/**
 * RBI's directory of digital lending apps (DLAs) deployed by regulated
 * entities, as compiled into data/index/dla-directory.json by
 * scripts/build-dla.ts.
 *
 * Only the columns LenderLens uses are kept. The grievance officer's name,
 * telephone and mobile numbers are deliberately not imported; the grievance
 * e-mail is kept, and shown as the lender's official complaint contact.
 *
 * Client-safe: types only.
 */

export const DLA_FORMAT_VERSION = 1;

/** One row of the directory: one app (or website) of one lender, on one channel. */
export interface DlaListing {
  /** The row in the workbook, for provenance. */
  readonly row: number;
  /** The regulated entity ("Entity Name"), as published. */
  readonly lender: string;
  /** "NBFC", "BANK", "HOUSING FINANCE COMPANY". */
  readonly lenderType: string;
  /** "Website of RE". */
  readonly lenderWebsite: string | null;
  /** "Name of the DLA". */
  readonly app: string;
  /** "Name of the owner of DLA": "Self owned" or the lending service provider. */
  readonly appOwner: string;
  /** "Available on (Website / Name of app store)", free text. */
  readonly availableOn: string;
  /** "Link to DLA", free text: usually one URL. */
  readonly link: string;
  /** "Email id of Grievance Redressal Officer": the lender's official complaint contact. */
  readonly grievanceEmails: readonly string[];
}

export interface DlaDirectoryFile {
  readonly formatVersion: number;
  readonly builtAt: string;
  readonly source: DlaSource;
  readonly listings: readonly DlaListing[];
}

export interface DlaSource {
  readonly label: string;
  readonly sourceFile: string;
  readonly sourceSheet: string;
  /** The date the file was exported from rbi.org.in: the directory gives no "as on" date of its own. */
  readonly asOf: string;
  readonly asOfIsFetchDate: true;
  readonly rowsRead: number;
  readonly rowsSkipped: number;
  readonly notes: readonly string[];
}

/** One lender that lists the app, as shown to the user. */
export interface DirectoryLender {
  /** As published in the directory. */
  readonly name: string;
  readonly lenderType: string;
  /** The lender's RBI record, when its name matches one exactly. */
  readonly record: {
    readonly id: string;
    readonly name: string;
    readonly cin: string | null;
    readonly standing: string;
  } | null;
  /** Official complaint contact (the grievance redressal officer's e-mail). */
  readonly complaintEmails: readonly string[];
  /** The listing rows for this site or app. */
  readonly apps: readonly {
    readonly app: string;
    readonly appOwner: string;
    readonly link: string;
    readonly row: number;
  }[];
}

/** What the directory says about a website or app. */
export interface DirectoryMatch {
  /** What was matched: a main domain, a full hostname on a shared host, or an app ("android:<package>", "ios:<id>"). */
  readonly key: string;
  readonly matchedBy: "website" | "app";
  readonly lenders: readonly DirectoryLender[];
  readonly source: DlaSource;
}
