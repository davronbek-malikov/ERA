import { BarChart3, BookOpen, BookOpenText, Bot, ClipboardCheck, FileCheck2, Highlighter, MessageSquareText, BookOpenCheck, CalendarDays, Compass, FolderTree, GraduationCap, Home, KeyRound, LayoutDashboard, Library, LineChart, Settings, Sparkles, Tags, TrendingUp, UserRoundCog, UserRoundMinus, Users, Wallet } from "lucide-react";

import { signOutAction } from "@/app/(public)/sign-in/actions";
import { AccountMenu } from "@/components/layout/account-menu";
import { AppShell, type NavGroup, type NavItem } from "@/components/layout/app-shell";
import { LanguageSwitcher } from "@/components/layout/language-switcher";
import { getCurrentUser } from "@/lib/auth";
import { getMessages, type Locale } from "@/lib/i18n";
import { getLocale } from "@/lib/i18n-server";
import { can, getManagementActor } from "@/server/management/actor";
import type { WorkspaceKind } from "@/server/workspace";

/*
 * Navigation for each workspace (docs/ERA_INFORMATION_ARCHITECTURE.md §4.3).
 * These lists are UX only. Every page checks access on the server (src/server/workspace.ts).
 */

const copy = {
  en: {
    workspace: { student: "Student", teacher: "Teacher", admin: "Admin" },
    roles: { STUDENT: "Student", INSTRUCTOR: "Teacher", ADMIN: "Administrator" },
    home: "Home",
    myLearning: "My learning",
    myProgress: "My progress",
    myHighlights: "My highlights",
    mySubmissions: "My submissions",
    tabs: { home: "Home", courses: "Courses", progress: "Progress", highlights: "Highlights", submissions: "Homework" },
    dashboard: "Dashboard",
    learningMaterials: "Learning materials",
    submissions: "Assignments",
    management: "Management",
    myCourses: "My courses",
    browse: "Browse courses",
    lessons: "Lessons",
    assignments: "Assignments",
    students: "Progress",
    myStudents: "My students",
    payments: "Payments",
    schedule: "Exams & schedule",
    studentManagement: "Student management",
    studentsGroup: "Students",
    teacherPermissions: "Teacher permissions",
    assistant: "ERA Assistant",
    chatbot: "Chatbot",
    messages: "Messages",
    studyRoom: "Study room",
    reserve: "Reserve (Zahira)",
    contentTools: "Content tools",
    courseEditor: "Course editor",
    lessonEditor: "Lesson editor",
    materials: "Materials",
    knowledge: "Knowledge base",
    account: "Account",
    settings: "Settings",
    overview: "Overview",
    people: "People",
    users: "Users",
    teachers: "Teacher profiles",
    content: "Content",
    courses: "Courses",
    subjects: "Subjects",
    categories: "Categories",
    insights: "Insights",
    analytics: "Analytics",
    progress: "Progress",
    adminAssistant: "Admin Assistant",
    viewSite: "View site",
    signOut: "Sign out",
    toTeacher: "Open Teacher Workspace",
    toAdmin: "Open Admin Workspace"
  },
  uz: {
    workspace: { student: "O'quvchi", teacher: "O'qituvchi", admin: "Admin" },
    roles: { STUDENT: "O'quvchi", INSTRUCTOR: "O'qituvchi", ADMIN: "Administrator" },
    home: "Bosh sahifa",
    myLearning: "Mening o'qishim",
    myProgress: "Natijalarim",
    myHighlights: "Belgilarim",
    mySubmissions: "Topshiriqlarim",
    tabs: { home: "Bosh", courses: "Kurslar", progress: "Natijalar", highlights: "Belgilar", submissions: "Vazifalar" },
    dashboard: "Boshqaruv paneli",
    learningMaterials: "O'quv materiallari",
    submissions: "Topshiriqlar",
    management: "Boshqaruv",
    myCourses: "Kurslarim",
    browse: "Kurslarni ko'rish",
    lessons: "Darslar",
    assignments: "Topshiriqlar",
    students: "Natijalar",
    myStudents: "O'quvchilarim",
    payments: "To'lovlar",
    schedule: "Imtihonlar va jadval",
    studentManagement: "O'quvchilarni boshqarish",
    studentsGroup: "O'quvchilar",
    teacherPermissions: "O'qituvchi ruxsatlari",
    assistant: "ERA Assistant",
    chatbot: "Chatbot",
    messages: "Xabarlar",
    studyRoom: "O'quv xonasi",
    reserve: "Zahira",
    contentTools: "Kontent vositalari",
    courseEditor: "Kurs muharriri",
    lessonEditor: "Dars muharriri",
    materials: "Materiallar",
    knowledge: "Bilimlar bazasi",
    account: "Hisob",
    settings: "Sozlamalar",
    overview: "Umumiy ko'rinish",
    people: "Foydalanuvchilar",
    users: "Foydalanuvchilar",
    teachers: "O'qituvchi profillari",
    content: "Kontent",
    courses: "Kurslar",
    subjects: "Fanlar",
    categories: "Kategoriyalar",
    insights: "Tahlil",
    analytics: "Analitika",
    progress: "Natijalar",
    adminAssistant: "Admin yordamchisi",
    viewSite: "Saytni ko'rish",
    signOut: "Chiqish",
    toTeacher: "O'qituvchi ish maydoni",
    toAdmin: "Admin ish maydoni"
  }
};

function buildNav(workspace: WorkspaceKind, locale: Locale, options: { teacherPayments?: boolean } = {}): { nav: NavGroup[]; tabs?: NavItem[]; home: string } {
  const t = copy[locale];

  if (workspace === "student") {
    // Phase 1 student menu: five pages, all built from the student's own data. "Browse courses" is in the account menu.
    const items: NavItem[] = [
      { href: "/learn", label: t.myLearning, icon: <Home />, matchNested: false },
      { href: "/learn/courses", label: t.myCourses, icon: <BookOpen /> },
      { href: "/learn/progress", label: t.myProgress, icon: <TrendingUp /> },
      { href: "/learn/highlights", label: t.myHighlights, icon: <Highlighter /> },
      { href: "/learn/submissions", label: t.mySubmissions, icon: <FileCheck2 /> }
    ];
    // The bottom bar on phones has five narrow slots, so it uses short labels.
    const short = [t.tabs.home, t.tabs.courses, t.tabs.progress, t.tabs.highlights, t.tabs.submissions];
    return { home: "/learn", nav: [{ items }], tabs: items.map((item, index) => ({ ...item, label: short[index] })) };
  }

  if (workspace === "teacher") {
    // Teacher menu (Phase 1). Older teacher pages still exist with their own access checks; they're just not in the menu.
    const dashboard: NavItem = { href: "/teacher/overview", label: t.dashboard, icon: <LayoutDashboard /> };
    const students: NavItem = { href: "/teacher/my-students", label: t.myStudents, icon: <Users /> };
    const materials: NavItem = { href: "/teacher/materials", label: t.learningMaterials, icon: <Library /> };
    const lessons: NavItem = { href: "/teacher/my-students/courses", label: t.lessons, icon: <BookOpenCheck /> };
    const submissions: NavItem = { href: "/teacher/submissions", label: t.submissions, icon: <ClipboardCheck /> };
    // Lesson study room: upload materials, AI writes the guide, the teacher reviews and publishes it.
    const study: NavItem = { href: "/teacher/study", label: t.studyRoom, icon: <BookOpenText /> };
    const reserve: NavItem = { href: "/teacher/my-students/reserve", label: t.reserve, icon: <UserRoundMinus /> };
    const payments: NavItem = { href: "/teacher/payments", label: t.payments, icon: <Wallet /> };
    const schedule: NavItem = { href: "/teacher/schedule", label: t.schedule, icon: <CalendarDays /> };
    // ERA Assistant has two parts: the chatbot and the Telegram message sender.
    const chatbot: NavItem = { href: "/teacher/assistant", label: t.chatbot, icon: <Bot />, matchNested: false };
    const messages: NavItem = { href: "/teacher/assistant/messages", label: t.messages, icon: <MessageSquareText /> };
    return {
      home: "/teacher/overview",
      nav: [
        { items: [dashboard, students, materials, lessons, submissions, study] },
        { label: t.management, items: [reserve, ...(options.teacherPayments ? [payments] : []), schedule] },
        { label: t.assistant, items: [chatbot, messages] }
      ],
      tabs: [dashboard, students, submissions, chatbot, messages]
    };
  }

  return {
    home: "/admin",
    nav: [
      { items: [{ href: "/admin", label: t.overview, icon: <LayoutDashboard />, matchNested: false }] },
      {
        label: t.studentsGroup,
        items: [
          { href: "/admin/students", label: t.studentManagement, icon: <UserRoundCog />, matchNested: false },
          { href: "/admin/students/reserve", label: t.reserve, icon: <UserRoundMinus /> },
          { href: "/admin/students/payments", label: t.payments, icon: <Wallet /> },
          { href: "/admin/students/schedule", label: t.schedule, icon: <CalendarDays /> },
          { href: "/admin/students/permissions", label: t.teacherPermissions, icon: <KeyRound /> }
        ]
      },
      {
        label: t.people,
        items: [
          { href: "/admin/users", label: t.users, icon: <Users /> },
          { href: "/admin/instructors", label: t.teachers, icon: <GraduationCap /> }
        ]
      },
      {
        label: t.content,
        items: [
          { href: "/admin/courses", label: t.courses, icon: <BookOpen /> },
          { href: "/admin/lessons", label: t.lessons, icon: <BookOpenCheck /> },
          { href: "/admin/materials", label: t.materials, icon: <FolderTree /> },
          { href: "/admin/knowledge", label: t.knowledge, icon: <Library /> },
          { href: "/admin/subjects", label: t.subjects, icon: <Tags /> },
          { href: "/admin/categories", label: t.categories, icon: <Tags /> }
        ]
      },
      {
        label: t.insights,
        items: [
          { href: "/admin/analytics", label: t.analytics, icon: <BarChart3 /> },
          { href: "/admin/progress", label: t.progress, icon: <LineChart /> },
          { href: "/admin/assistant", label: t.adminAssistant, icon: <Sparkles /> }
        ]
      },
      { label: t.account, items: [{ href: "/admin/settings", label: t.settings, icon: <Settings /> }] }
    ]
  };
}

type WorkspaceShellProps = {
  workspace: WorkspaceKind;
  children: React.ReactNode;
  assistant?: React.ReactNode;
};

/** Server wrapper around AppShell: picks the role's navigation and builds the top bar. */
export async function WorkspaceShell({ workspace, children, assistant }: WorkspaceShellProps) {
  const [user, locale] = await Promise.all([getCurrentUser(), getLocale()]);
  const t = copy[locale];
  const messages = getMessages(locale);
  const managementActor = workspace === "teacher" ? await getManagementActor(user, "teacher") : null;
  const { nav, tabs, home } = buildNav(workspace, locale, { teacherPayments: managementActor ? can(managementActor, "viewPayments") : false });
  const role = (user?.role ?? "STUDENT") as keyof typeof t.roles;

  // Only admins have a second workspace. Teacher data stays scoped to their own instructor profile.
  const switchTo =
    user?.role === "ADMIN"
      ? workspace === "admin"
        ? { href: "/teacher", label: t.toTeacher }
        : { href: "/admin", label: t.toAdmin }
      : undefined;

  return (
    <AppShell
      workspaceLabel={t.workspace[workspace]}
      homeHref={home}
      nav={nav}
      mobileTabs={tabs}
      assistant={assistant}
      topBarActions={
        <>
          <LanguageSwitcher
            locale={locale}
            label={messages.language.short}
            englishLabel={messages.language.english}
            uzbekLabel={messages.language.uzbek}
            compact
          />
          {user ? (
            <AccountMenu
              name={user.name}
              roleLabel={t.roles[role] ?? user.role}
              settingsHref={workspace === "student" ? undefined : "/admin/settings"}
              switchTo={switchTo}
              labels={{ viewSite: t.viewSite, settings: t.settings, signOut: t.signOut, account: t.account }}
              links={workspace === "student" ? [{ href: "/courses", label: t.browse, icon: <Compass /> }] : []}
              signOutAction={signOutAction}
            />
          ) : null}
        </>
      }
    >
      {children}
    </AppShell>
  );
}
