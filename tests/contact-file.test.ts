import { describe, expect, test } from 'bun:test';
import { readContactFile, readCsv } from '../apps/platform/web/src/mail/contact-file';

describe('contact import', () => {
  test('CSV cells can hold commas, quotes and line breaks', () => {
    expect(readCsv('a,"b, ""c""\nd",e\r\n1,2,3')).toEqual([
      ['a', 'b, "c"\nd', 'e'],
      ['1', '2', '3'],
    ]);
  });

  test('a Gmail export: first and last name, several addresses in one cell', () => {
    const csv =
      'First Name,Last Name,E-mail 1 - Label,E-mail 1 - Value\n' +
      'Nora,Lindqvist,* Work,nora@a.test ::: nora@b.test\nKai,,Other,KAI@c.test\nNo,Mail,,\n';
    expect(readContactFile('contacts.csv', csv)).toEqual([
      { email: 'nora@a.test', name: 'Nora Lindqvist' },
      { email: 'nora@b.test', name: 'Nora Lindqvist' },
      { email: 'kai@c.test', name: 'Kai' },
    ]);
  });

  test('an Outlook export: type and display name columns are not addresses', () => {
    const csv =
      '\ufeffFirst Name;Last Name;E-mail Address;E-mail Type;E-mail Display Name\nSam;Bell;sam@a.test;SMTP;Sam Bell (sam@a.test)\n';
    expect(readContactFile('outlook.CSV', csv)).toEqual([
      { email: 'sam@a.test', name: 'Sam Bell' },
    ]);
  });

  test('a list without titles, and the same person twice', () => {
    expect(readContactFile('x.csv', 'Mia,mia@a.test\nMia,MIA@a.test\nnobody,here\n')).toEqual([
      { email: 'mia@a.test', name: 'Mia' },
    ]);
  });

  test('vCards, with folded lines and grouped fields', () => {
    const vcf =
      'BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Rivera\\, Alex\r\nitem1.EMAIL;type=INTERNET:alex@very-long\r\n -name.test\r\nEMAIL:a2@b.test\r\nEND:VCARD\r\nBEGIN:VCARD\r\nFN:No Mail\r\nEND:VCARD\r\n';
    expect(readContactFile('people.vcf', vcf)).toEqual([
      { email: 'alex@very-long-name.test', name: 'Rivera, Alex' },
      { email: 'a2@b.test', name: 'Rivera, Alex' },
    ]);
  });
});
