import { canCreateCourse, getCourseCreatorEmails } from './courseCreators';

describe('course creator allowlist', () => {
  const original = process.env.COURSE_CREATOR_EMAILS;

  afterEach(() => {
    if (original === undefined) delete process.env.COURSE_CREATOR_EMAILS;
    else process.env.COURSE_CREATOR_EMAILS = original;
  });

  it('lets anyone create when the variable is unset or empty', () => {
    delete process.env.COURSE_CREATOR_EMAILS;
    expect(canCreateCourse('anyone@bu.edu')).toBe(true);

    process.env.COURSE_CREATOR_EMAILS = ' , ';
    expect(canCreateCourse('anyone@bu.edu')).toBe(true);
  });

  it('only lets listed emails create when the variable is set, ignoring case and spacing', () => {
    process.env.COURSE_CREATOR_EMAILS = ' Prof@BU.edu ,ta@bu.edu';

    expect(getCourseCreatorEmails()).toEqual(['prof@bu.edu', 'ta@bu.edu']);
    expect(canCreateCourse('prof@bu.edu')).toBe(true);
    expect(canCreateCourse('  TA@bu.EDU ')).toBe(true);
    expect(canCreateCourse('student@bu.edu')).toBe(false);
    expect(canCreateCourse(null)).toBe(false);
  });
});
