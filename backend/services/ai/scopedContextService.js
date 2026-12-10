const dbService = require('../../utils/dbService');

class ScopedContextService {
  sanitizeEmployee(emp) {
    if (!emp) return emp;
    const { salary, salaryCurrency, ...safe } = emp;
    return safe;
  }

  sanitizeProject(project, role) {
    if (!project) return project;
    if (role === 'employee') {
      const { budget, actualExpenditure, ...safe } = project;
      return safe;
    }
    return project;
  }

  async loadScopedWorkspaceData(user) {
    const [
      employees,
      departments,
      projects,
      teams,
      tasks,
      meetings,
      compliance,
      interviews,
      alerts,
      notifications,
      auditLogs
    ] = await Promise.all([
      dbService.findAll('employees'),
      dbService.findAll('departments'),
      dbService.findAll('projects'),
      dbService.findAll('teams'),
      dbService.findAll('tasks'),
      dbService.findAll('meetings'),
      dbService.findAll('compliance'),
      dbService.findAll('interviews'),
      dbService.findAll('alerts'),
      dbService.findAll('notifications'),
      user.role === 'admin' ? dbService.findAll('auditLogs') : Promise.resolve([])
    ]);

    const employedStaff = employees.filter((e) => e.status !== 'inactive');
    const safeEmployedStaff = employedStaff.map((e) => this.sanitizeEmployee(e));
    const employeeNameByUserId = new Map(employees.map((e) => [String(e.userId), e.name]));
    const myNotifications = notifications.filter((n) => String(n.userId) === String(user.id));

    if (user.role === 'admin') {
      return {
        scope: 'organization',
        employees: safeEmployedStaff,
        allEmployees: employees.map((e) => this.sanitizeEmployee(e)),
        departments,
        allDepartmentNames: departments.map((d) => d.name),
        projects,
        teams,
        tasks,
        meetings,
        compliance: compliance.filter((c) => c.status === 'active'),
        interviews,
        alerts,
        notifications: myNotifications,
        auditLogs,
        employeeNameByUserId
      };
    }

    if (user.role === 'manager') {
      const selfEmp = safeEmployedStaff.find((e) => String(e.userId) === String(user.id));
      const managedTeams = teams.filter(
        (t) =>
          String(t.managerId) === String(user.id) ||
          (t.members || []).some((m) => String(m.userId) === String(user.id))
      );
      const managedTeamMemberIds = new Set(
        managedTeams.flatMap((t) => (t.members || []).map((m) => String(m.userId)))
      );
      const headedDeptNames = new Set(
        departments
          .filter((d) => String(d.departmentHeadId) === String(user.id))
          .map((d) => d.name)
      );
      if (selfEmp?.department && /manager|lead|cto|coo/i.test(selfEmp.position || '')) {
        headedDeptNames.add(selfEmp.department);
      }

      const teamEmployees = safeEmployedStaff.filter(
        (e) =>
          String(e.managerId) === String(user.id) ||
          managedTeamMemberIds.has(String(e.userId)) ||
          headedDeptNames.has(e.department) ||
          String(e.userId) === String(user.id)
      );
      const scopedUserIds = new Set(teamEmployees.map((e) => String(e.userId)));
      scopedUserIds.add(String(user.id));

      const scopedTasks = tasks.filter(
        (t) => scopedUserIds.has(String(t.assignedTo)) || String(t.assignedBy) === String(user.id)
      );
      const scopedMeetings = meetings.filter(
        (m) =>
          String(m.organizer) === String(user.id) ||
          (m.participants || []).some((p) => scopedUserIds.has(String(p)))
      );
      const scopedAlerts = alerts.filter(
        (a) => !a.userId || scopedUserIds.has(String(a.userId))
      );
      const scopedDepartments = departments.filter(
        (d) =>
          String(d.departmentHeadId) === String(user.id) ||
          headedDeptNames.has(d.name) ||
          (selfEmp?.department && d.name === selfEmp.department)
      );
      const scopedTaskProjects = new Set(scopedTasks.map((t) => t.projectName).filter(Boolean));
      const scopedProjects = projects.filter(
        (p) =>
          String(p.projectManagerId) === String(user.id) ||
          (p.assignedEmployeeIds || []).some((id) => scopedUserIds.has(String(id))) ||
          scopedTaskProjects.has(p.name)
      );
      const scopedInterviews = interviews.filter(
        (i) =>
          (i.interviewers || []).map(String).includes(String(user.id)) ||
          headedDeptNames.has(i.department) ||
          (selfEmp?.department && i.department === selfEmp.department)
      );

      return {
        scope: 'team',
        employees: teamEmployees,
        allEmployees: teamEmployees,
        departments: scopedDepartments,
        allDepartmentNames: departments.map((d) => d.name),
        projects: scopedProjects,
        teams: managedTeams,
        tasks: scopedTasks,
        meetings: scopedMeetings,
        compliance: compliance.filter((c) => c.status === 'active'),
        interviews: scopedInterviews,
        alerts: scopedAlerts,
        notifications: myNotifications,
        auditLogs: [],
        employeeNameByUserId
      };
    }

    // Employee strict isolation: personal records only
    const myTeams = teams.filter((t) => (t.members || []).some((m) => String(m.userId) === String(user.id)));
    const myTasks = tasks.filter((t) => String(t.assignedTo) === String(user.id));
    const myMeetings = meetings.filter(
      (m) => String(m.organizer) === String(user.id) || (m.participants || []).map(String).includes(String(user.id))
    );
    const myAlerts = alerts.filter((a) => !a.userId || String(a.userId) === String(user.id));
    const selfEmployee = safeEmployedStaff.filter((e) => String(e.userId) === String(user.id));
    const myTaskProjects = new Set(myTasks.map((t) => t.projectName).filter(Boolean));
    const myProjects = projects
      .filter(
        (p) =>
          (p.assignedEmployeeIds || []).map(String).includes(String(user.id)) ||
          myTaskProjects.has(p.name)
      )
      .map((p) => this.sanitizeProject(p, 'employee'));

    return {
      scope: 'personal',
      employees: selfEmployee,
      allEmployees: selfEmployee,
      departments: [],
      allDepartmentNames: departments.map((d) => d.name),
      projects: myProjects,
      teams: myTeams,
      tasks: myTasks,
      meetings: myMeetings,
      compliance: compliance.filter((c) => c.status === 'active'),
      interviews: [],
      alerts: myAlerts,
      notifications: myNotifications,
      auditLogs: [],
      employeeNameByUserId
    };
  }
}

module.exports = new ScopedContextService();
