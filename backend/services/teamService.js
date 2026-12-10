const dbService = require('../utils/dbService');
const { v4: uuidv4 } = require('uuid');
const notificationService = require('./notificationService');

const createTeam = async (data, user) => {
  const { name, description, members = [] } = data;
  
  if (!name) {
    throw new Error('Team name is required');
  }

  const team = {
    id: uuidv4(),
    name,
    description: description || '',
    managerId: user.id,
    managerName: user.name,
    members: members.map(m => ({
      userId: m.userId,
      role: m.role || 'member',
      joinedAt: new Date().toISOString()
    })),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };

  const teams = await dbService.read('teams.json') || [];
  teams.push(team);
  await dbService.write('teams.json', teams);

  // Notify all assigned members
  for (const m of team.members) {
    notificationService.createNotification(m.userId, {
      type: 'info',
      category: 'team',
      title: 'Added to a new team',
      message: `You have been added to "${team.name}" as ${m.role}.`,
    }).catch(() => {});
  }

  return team;
};

const enrichTeams = async (teams) => {
  const employees = (await dbService.read('employees.json')) || [];
  const nameByUserId = new Map(employees.map((e) => [String(e.userId), e.name]));
  return (teams || []).map((team) => ({
    ...team,
    members: (team.members || []).map((m) => ({
      ...m,
      name: m.name || nameByUserId.get(String(m.userId)) || `User ${m.userId}`
    }))
  }));
};

const getAllTeams = async (user) => {
  const teams = await dbService.read('teams.json') || [];
  
  // Admin sees all teams
  if (user.role === 'admin') {
    return enrichTeams(teams);
  }
  
  // Manager sees their teams
  if (user.role === 'manager') {
    return enrichTeams(teams.filter(t => String(t.managerId) === String(user.id)));
  }
  
  // Employee sees teams they're part of
  return enrichTeams(teams.filter(t => t.members.some(m => String(m.userId) === String(user.id))));
};

const getTeamById = async (id, user) => {
  const teams = await dbService.read('teams.json') || [];
  const team = teams.find(t => t.id === id);
  
  if (!team) {
    throw new Error('Team not found');
  }
  
  // Check access rights
  if (user.role !== 'admin' && 
      String(team.managerId) !== String(user.id) && 
      !team.members.some(m => String(m.userId) === String(user.id))) {
    throw new Error('Access denied');
  }
  
  const [enriched] = await enrichTeams([team]);
  return enriched;
};

const updateTeam = async (id, data, user) => {
  const teams = await dbService.read('teams.json') || [];
  const index = teams.findIndex(t => t.id === id);
  
  if (index === -1) {
    throw new Error('Team not found');
  }
  
  const team = teams[index];
  
  // Only manager or admin can update
  if (user.role !== 'admin' && team.managerId !== user.id) {
    throw new Error('Access denied');
  }
  
  teams[index] = {
    ...team,
    ...data,
    id: team.id,
    managerId: team.managerId,
    updatedAt: new Date().toISOString()
  };
  
  await dbService.write('teams.json', teams);
  return teams[index];
};

const deleteTeam = async (id, user) => {
  const teams = await dbService.read('teams.json') || [];
  const team = teams.find(t => t.id === id);
  
  if (!team) {
    throw new Error('Team not found');
  }
  
  if (user.role !== 'admin' && team.managerId !== user.id) {
    throw new Error('Access denied');
  }
  
  const filtered = teams.filter(t => t.id !== id);
  await dbService.write('teams.json', filtered);
};

const addTeamMember = async (id, data, user) => {
  const { userId, role = 'member' } = data;
  const teams = await dbService.read('teams.json') || [];
  const index = teams.findIndex(t => t.id === id);
  
  if (index === -1) {
    throw new Error('Team not found');
  }
  
  const team = teams[index];
  
  if (user.role !== 'admin' && team.managerId !== user.id) {
    throw new Error('Access denied');
  }
  
  // Check if member already exists
  if (team.members.some(m => m.userId === userId)) {
    throw new Error('User is already a team member');
  }
  
  team.members.push({
    userId,
    role,
    joinedAt: new Date().toISOString()
  });
  
  team.updatedAt = new Date().toISOString();
  teams[index] = team;
  
  await dbService.write('teams.json', teams);

  // Notify the new member
  notificationService.createNotification(userId, {
    type: 'info',
    category: 'team',
    title: 'Added to team',
    message: `You have been added to "${team.name}" as ${role}.`,
  }).catch(() => {});

  return team;
};

const removeTeamMember = async (id, memberId, user) => {
  const teams = await dbService.read('teams.json') || [];
  const index = teams.findIndex(t => t.id === id);
  
  if (index === -1) {
    throw new Error('Team not found');
  }
  
  const team = teams[index];
  
  if (user.role !== 'admin' && team.managerId !== user.id) {
    throw new Error('Access denied');
  }
  
  team.members = team.members.filter(m => m.userId !== memberId);
  team.updatedAt = new Date().toISOString();
  teams[index] = team;
  
  await dbService.write('teams.json', teams);
  return team;
};

const getTeamProgress = async (id, user) => {
  const team = await getTeamById(id, user);
  const tasks = await dbService.read('tasks.json') || [];
  
  // Get tasks assigned to team members
  const teamMemberIds = team.members.map(m => m.userId);
  const teamTasks = tasks.filter(t => teamMemberIds.includes(t.assignedTo));
  
  const progress = {
    totalTasks: teamTasks.length,
    completed: teamTasks.filter(t => t.status === 'completed').length,
    inProgress: teamTasks.filter(t => ['in-progress', 'in-review', 'blocked', 'overdue'].includes(t.status)).length,
    pending: teamTasks.filter(t => t.status === 'pending').length,
    completionRate: teamTasks.length > 0 
      ? Math.round((teamTasks.filter(t => t.status === 'completed').length / teamTasks.length) * 100)
      : 0,
    members: team.members.map(member => {
      const memberTasks = teamTasks.filter(t => t.assignedTo === member.userId);
      return {
        userId: member.userId,
        role: member.role,
        totalTasks: memberTasks.length,
        completed: memberTasks.filter(t => t.status === 'completed').length,
        completionRate: memberTasks.length > 0
          ? Math.round((memberTasks.filter(t => t.status === 'completed').length / memberTasks.length) * 100)
          : 0
      };
    })
  };
  
  return progress;
};

const getMyTeam = async (user) => {
  const teams = await dbService.read('teams.json') || [];
  const myTeam = teams.find(t => t.members.some(m => m.userId === user.id));
  
  if (!myTeam) {
    throw new Error('You are not part of any team');
  }
  
  // Get team progress
  const progress = await getTeamProgress(myTeam.id, user);
  
  return {
    ...myTeam,
    progress
  };
};

module.exports = {
  createTeam,
  getAllTeams,
  getTeamById,
  updateTeam,
  deleteTeam,
  addTeamMember,
  removeTeamMember,
  getTeamProgress,
  getMyTeam
};
