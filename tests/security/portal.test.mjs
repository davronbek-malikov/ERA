/**
 * Phase 1 portal pages — HTTP permission tests.
 * Students: My progress, My highlights, My submissions show only the signed-in student's own data, and never the
 * teacher's private homework note. Teachers: Dashboard, Assignments & submissions, Learning materials show only
 * their own students. Anonymous visitors are sent to sign-in. Runs against the build started by run.mjs.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { PrismaClient } from "@prisma/client";

import { as, fx, get } from "./helpers.mjs";

const prisma = new PrismaClient();
const { users: u, lessons: l, courses: c, instructors: ins } = fx;
const studentA = as(u.studentA);
const studentB = as(u.studentB);
const teacherA = as(u.teacherA);
const teacherB = as(u.teacherB);

const MARK = {
  highlightA: "PORTAL_HIGHLIGHT_OF_STUDENT_A",
  highlightB: "PORTAL_HIGHLIGHT_OF_STUDENT_B",
  noteA: "PORTAL_NOTE_OF_STUDENT_A",
  teacherNote: "PORTAL_TEACHER_PRIVATE_NOTE",
  workA: "https://github.com/era-test/PORTAL_WORK_OF_STUDENT_A",
  workB: "https://github.com/era-test/PORTAL_WORK_OF_STUDENT_B"
};

const created = { annotations: [], reviews: [] };

before(async () => {
  const enrollment = (userId) => prisma.enrollment.findFirstOrThrow({ where: { userId, courseId: c.courseA.id, instructorId: ins.instructorA } });
  const [enrollmentA, enrollmentB] = await Promise.all([enrollment(u.studentA.id), enrollment(u.studentB.id)]);
  for (const [userId, quote, note] of [
    [u.studentA.id, MARK.highlightA, MARK.noteA],
    [u.studentB.id, MARK.highlightB, null]
  ]) {
    const row = await prisma.studyAnnotation.create({ data: { userId, lessonId: l.lessonA1.id, language: "uz", sectionId: "s1", quote, start: 0, note } });
    created.annotations.push(row.id);
  }
  for (const [enrollmentId, githubUrl] of [
    [enrollmentA.id, MARK.workA],
    [enrollmentB.id, MARK.workB]
  ]) {
    const row = await prisma.homeworkReview.upsert({
      where: { enrollmentId_lessonId: { enrollmentId, lessonId: l.lessonA1.id } },
      create: { enrollmentId, lessonId: l.lessonA1.id, status: "SUBMITTED", githubUrl, note: MARK.teacherNote, submittedAt: new Date() },
      update: { status: "SUBMITTED", githubUrl, note: MARK.teacherNote, submittedAt: new Date() }
    });
    created.reviews.push(row.id);
  }
});

after(async () => {
  await prisma.studyAnnotation.deleteMany({ where: { id: { in: created.annotations } } });
  await prisma.homeworkReview.deleteMany({ where: { id: { in: created.reviews } } });
  await prisma.$disconnect();
});

const isRedirect = (status) => status >= 300 && status < 400;
/** A page either redirects or renders; for a blocked role it must not contain the marker either way. */
const page = (path, session) => get(path, { session });

describe("Phase 1 portal: anonymous visitors", () => {
  for (const path of ["/learn/progress", "/learn/highlights", "/learn/submissions", "/teacher/overview", "/teacher/submissions", "/teacher/materials"]) {
    test(`signed out ${path} → sign-in, no data`, async () => {
      const response = await page(path);
      assert.ok(isRedirect(response.status) && (response.location ?? "").includes("/sign-in"), `${response.status} ${response.location}`);
      for (const marker of Object.values(MARK)) assert.ok(!response.text.includes(marker));
    });
  }
});

describe("Phase 1 portal: student pages show only the student's own data", () => {
  test("My highlights: own highlight and note, never another student's", async () => {
    const response = await page("/learn/highlights", studentA);
    assert.equal(response.status, 200);
    assert.ok(response.text.includes(MARK.highlightA));
    assert.ok(response.text.includes(MARK.noteA));
    assert.ok(!response.text.includes(MARK.highlightB));
  });

  test("My submissions: own homework status and link, never the teacher's private note or another student's work", async () => {
    const response = await page("/learn/submissions", studentA);
    assert.equal(response.status, 200);
    assert.ok(response.text.includes(MARK.workA));
    assert.ok(!response.text.includes(MARK.workB));
    assert.ok(!response.text.includes(MARK.teacherNote), "teacher note leaked to the student");
  });

  test("My progress renders the student's course month", async () => {
    const response = await page("/learn/progress", studentA);
    assert.equal(response.status, 200);
    assert.ok(!response.text.includes(MARK.highlightB));
  });

  test("the other student sees their own highlight, not student A's", async () => {
    const response = await page("/learn/highlights", studentB);
    assert.equal(response.status, 200);
    assert.ok(response.text.includes(MARK.highlightB));
    assert.ok(!response.text.includes(MARK.highlightA));
  });

  for (const path of ["/learn/progress", "/learn/highlights", "/learn/submissions"]) {
    test(`teacher opening ${path} sees no student data`, async () => {
      const response = await page(path, teacherA);
      for (const marker of Object.values(MARK)) assert.ok(!response.text.includes(marker), `${marker} leaked on ${path}`);
    });
  }
});

describe("Phase 1 portal: teacher pages are scoped to the teacher's own students", () => {
  test("Assignments & submissions: teacher A sees their students' submitted homework", async () => {
    const response = await page("/teacher/submissions", teacherA);
    assert.equal(response.status, 200);
    assert.ok(response.text.includes(MARK.workA));
    assert.ok(response.text.includes(MARK.workB));
    assert.ok(!response.text.includes(MARK.teacherNote), "list should not print notes");
  });

  test("Assignments & submissions: teacher B sees none of teacher A's students", async () => {
    const response = await page("/teacher/submissions", teacherB);
    assert.equal(response.status, 200);
    assert.ok(!response.text.includes(MARK.workA));
    assert.ok(!response.text.includes(MARK.workB));
  });

  for (const path of ["/teacher/overview", "/teacher/submissions", "/teacher/materials"]) {
    test(`student opening ${path} is sent away with no data`, async () => {
      const response = await page(path, studentA);
      for (const marker of Object.values(MARK)) assert.ok(!response.text.includes(marker), `${marker} leaked on ${path}`);
      assert.ok(isRedirect(response.status) || response.text.includes("NEXT_REDIRECT") || response.text.includes("/learn"), `${response.status}`);
    });
  }

  test("Dashboard and Learning materials render for the teacher", async () => {
    assert.equal((await page("/teacher/overview", teacherA)).status, 200);
    assert.equal((await page("/teacher/materials", teacherA)).status, 200);
  });
});
