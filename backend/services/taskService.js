const dbService = require('../utils/dbService');
const auditService = require('./auditService');
const alertService = require('./alertService');
const employeeService = require('./employeeService');
const notificationService = require('./notificationService');
const automationOutbox = require('./automation/automationOutbox');

const COLLECTION = 'tasks';

class TaskService {
  async createTask(taskData, createdBy) {
    try {
      const task = {
        title: taskData.title,
        description: taskData.description,
        projectName: taskData.projectName || null,
        assignedTo: taskData.assignedTo,
        assignedBy: createdBy,
        priority: taskData.priority || 'medium',
        status: taskData.status || 'pending',
        deadline: taskData.deadline,
        estimatedHours: taskData.estimatedHours || null,
        actualHours: taskData.actualHours || null,
        tags: taskData.tags || [],
        dependencies: taskData.dependencies || [],
        progress: 0,
        delayRisk: 'none'
      };

      const createdTask = await dbService.create(COLLECTION, task);

      // Resolve assigner name for rich notification
      let assignerName = 'Manager';
      try {
        const assigner = await dbService.findById('users', createdBy);
        if (assigner?.name) assignerName = assigner.name;
      } catch (_) {}

      const taskUrl = `/tasks?taskId=${createdTask.id}`;
      const deadlineStr = task.deadline ? new Date(task.deadline).toLocaleDateString() : 'No deadline';
      notificationService.createNotification(task.assignedTo, {
        type: 'info',
        category: 'task',
        priority: task.priority === 'critical' ? 'critical' : task.priority === 'high' ? 'high' : 'normal',
        title: `New Task Assigned: ${task.title}`,
        message: `Assigned by ${assignerName} · Priority: ${String(task.priority || 'medium').toUpperCase()} · Deadline: ${deadlineStr}`,
        actionUrl: taskUrl,
        actions: [
          { label: 'VIEW TASK', action: 'navigate', url: taskUrl },
          { label: 'ACKNOWLEDGE', action: 'ack' }
        ],
        sender: { id: String(createdBy), name: assignerName },
        idempotencyKey: `task_assigned:${createdTask.id}:${task.assignedTo}`,
        metadata: {
          taskId: String(createdTask.id),
          assignedBy: String(createdBy),
          assignedByName: assignerName,
          priority: task.priority,
          deadline: task.deadline
        }
      }).catch(() => {});

      // Update employee performance
      await this.updateEmployeeTaskCount(task.assignedTo);

      // Check for workload issues
      await this.checkWorkloadBalance(task.assignedTo);

      // Log audit
      await auditService.log({
        action: 'TASK_CREATED',
        performedBy: createdBy,
        targetResource: 'tasks',
        targetId: createdTask.id,
        details: { title: task.title, assignedTo: task.assignedTo }
      });

      await automationOutbox
        .enqueueEvent(
          'task.created',
          { taskId: String(createdTask.id), assignedTo: task.assignedTo, priority: task.priority, deadline: task.deadline },
          { eventKey: `task.created:${createdTask.id}` }
        )
        .catch(() => {});

      return createdTask;
    } catch (error) {
      throw error;
    }
  }

  async getAllTasks(filters = {}) {
    try {
      let tasks = await dbService.findAll(COLLECTION);

      // Apply filters
      if (filters.assignedTo) {
        tasks = tasks.filter(task => task.assignedTo === filters.assignedTo);
      }

      if (filters.assignedBy) {
        tasks = tasks.filter(task => task.assignedBy === filters.assignedBy);
      }

      if (filters.status) {
        tasks = tasks.filter(task => task.status === filters.status);
      }

      if (filters.priority) {
        tasks = tasks.filter(task => task.priority === filters.priority);
      }

      if (filters.projectName) {
        tasks = tasks.filter(task => task.projectName === filters.projectName);
      }

      return tasks;
    } catch (error) {
      throw error;
    }
  }

  async getTaskById(id) {
    try {
      const task = await dbService.findById(COLLECTION, id);

      if (!task) {
        const error = new Error('Task not found');
        error.statusCode = 404;
        throw error;
      }

      return task;
    } catch (error) {
      throw error;
    }
  }

  async updateTask(id, updates, updatedBy) {
    try {
      const task = await this.getTaskById(id);
      const oldStatus = task.status;

      const updatedTask = await dbService.update(COLLECTION, id, updates);
      const taskUrl = `/tasks?taskId=${id}`;
      let actorName = 'Team Member';
      try {
        const actor = await dbService.findById('users', updatedBy);
        if (actor?.name) actorName = actor.name;
      } catch (_) {}

      // 1. Task Reassigned
      if (updates.assignedTo && String(updates.assignedTo) !== String(task.assignedTo)) {
        notificationService.createNotification(updates.assignedTo, {
          type: 'info',
          category: 'task',
          priority: updatedTask.priority === 'high' || updatedTask.priority === 'critical' ? updatedTask.priority : 'normal',
          title: `Task Assigned to You: ${updatedTask.title}`,
          message: `Reassigned by ${actorName} · Priority: ${String(updatedTask.priority || 'medium').toUpperCase()}`,
          actionUrl: taskUrl,
          actions: [
            { label: 'VIEW TASK', action: 'navigate', url: taskUrl },
            { label: 'ACKNOWLEDGE', action: 'ack' }
          ],
          idempotencyKey: `task_reassigned:${id}:${updates.assignedTo}:${updatedTask.updatedAt}`,
          metadata: { taskId: String(id), reassignedBy: String(updatedBy) }
        }).catch(() => {});
      }

      // 2. Priority Changed
      if (updates.priority && updates.priority !== task.priority && updatedTask.assignedTo) {
        notificationService.createNotification(updatedTask.assignedTo, {
          type: 'warning',
          category: 'task',
          priority: updates.priority === 'critical' ? 'critical' : updates.priority === 'high' ? 'high' : 'normal',
          title: `Task Priority Updated: ${updatedTask.title}`,
          message: `Priority changed from ${task.priority} to ${updates.priority} by ${actorName}.`,
          actionUrl: taskUrl,
          actions: [{ label: 'VIEW TASK', action: 'navigate', url: taskUrl }],
          idempotencyKey: `task_priority:${id}:${updates.priority}:${updatedTask.updatedAt}`,
          metadata: { taskId: String(id), oldPriority: task.priority, newPriority: updates.priority }
        }).catch(() => {});
      }

      // 3. Deadline Changed
      if (updates.deadline && updates.deadline !== task.deadline && updatedTask.assignedTo) {
        notificationService.createNotification(updatedTask.assignedTo, {
          type: 'info',
          category: 'task',
          priority: 'high',
          title: `Task Deadline Changed: ${updatedTask.title}`,
          message: `Deadline updated to ${new Date(updates.deadline).toLocaleDateString()} by ${actorName}.`,
          actionUrl: taskUrl,
          actions: [{ label: 'VIEW TASK', action: 'navigate', url: taskUrl }],
          idempotencyKey: `task_deadline_changed:${id}:${updates.deadline}`,
          metadata: { taskId: String(id), deadline: updates.deadline }
        }).catch(() => {});
      }

      // 4. Task Completed -> notify assigner
      if (updates.status === 'completed' && oldStatus !== 'completed') {
        await this.updateEmployeeTaskCount(task.assignedTo);
        if (task.assignedBy && String(task.assignedBy) !== String(updatedBy)) {
          notificationService.createNotification(task.assignedBy, {
            type: 'success',
            category: 'task',
            priority: 'normal',
            title: `Task Completed: ${updatedTask.title}`,
            message: `${actorName} marked "${updatedTask.title}" as completed.`,
            actionUrl: taskUrl,
            actions: [{ label: 'VIEW TASK', action: 'navigate', url: taskUrl }],
            idempotencyKey: `task_completed:${id}`,
            metadata: { taskId: String(id), completedBy: String(updatedBy) }
          }).catch(() => {});
        }
      }

      // 5. Task Rejected / Sent Back from review
      if (
        oldStatus === 'in-review' &&
        (updates.status === 'pending' || updates.status === 'in-progress' || updates.status === 'blocked') &&
        updatedTask.assignedTo &&
        String(updatedTask.assignedTo) !== String(updatedBy)
      ) {
        notificationService.createNotification(updatedTask.assignedTo, {
          type: 'warning',
          category: 'task',
          priority: 'high',
          title: `Task Sent Back: ${updatedTask.title}`,
          message: `${actorName} returned "${updatedTask.title}" to ${updates.status}.`,
          actionUrl: taskUrl,
          actions: [{ label: 'VIEW TASK', action: 'navigate', url: taskUrl }],
          idempotencyKey: `task_sent_back:${id}:${updatedTask.updatedAt}`,
          metadata: { taskId: String(id), status: updates.status }
        }).catch(() => {});
      }

      // 6. Comment Added
      if (Array.isArray(updates.comments) && updates.comments.length > (task.comments || []).length) {
        const targetUid =
          String(updatedBy) === String(updatedTask.assignedTo) ? task.assignedBy : updatedTask.assignedTo;
        if (targetUid && String(targetUid) !== String(updatedBy)) {
          notificationService.createNotification(targetUid, {
            type: 'info',
            category: 'task',
            priority: 'informational',
            title: `New Comment on Task: ${updatedTask.title}`,
            message: `${actorName} added a comment on "${updatedTask.title}".`,
            actionUrl: taskUrl,
            actions: [{ label: 'VIEW TASK', action: 'navigate', url: taskUrl }],
            idempotencyKey: `task_comment:${id}:${updates.comments.length}`,
            metadata: { taskId: String(id) }
          }).catch(() => {});
        }
      }

      // 7. Description Updated
      if (
        updates.description !== undefined &&
        updates.description !== task.description &&
        updatedTask.assignedTo &&
        String(updatedTask.assignedTo) !== String(updatedBy)
      ) {
        notificationService.createNotification(updatedTask.assignedTo, {
          type: 'info',
          category: 'task',
          priority: 'informational',
          title: `Task Description Updated: ${updatedTask.title}`,
          message: `${actorName} updated the details for "${updatedTask.title}".`,
          actionUrl: taskUrl,
          actions: [{ label: 'VIEW TASK', action: 'navigate', url: taskUrl }],
          idempotencyKey: `task_desc:${id}:${updatedTask.updatedAt}`,
          metadata: { taskId: String(id) }
        }).catch(() => {});
      }

      // Check for delay risk after update
      await this.analyzeTaskDelayRisk(id);

      // Log audit
      await auditService.log({
        action: 'TASK_UPDATED',
        performedBy: updatedBy,
        targetResource: 'tasks',
        targetId: id,
        details: { updates }
      });

      const evtName = updates.status === 'completed' && oldStatus !== 'completed' ? 'task.completed' : 'task.updated';
      await automationOutbox
        .enqueueEvent(
          evtName,
          { taskId: String(id), status: updatedTask.status, assignedTo: updatedTask.assignedTo, priority: updatedTask.priority },
          { eventKey: `${evtName}:${id}:${updatedTask.updatedAt}` }
        )
        .catch(() => {});

      return updatedTask;
    } catch (error) {
      throw error;
    }
  }

  async deleteTask(id, deletedBy) {
    try {
      const task = await this.getTaskById(id);

      await dbService.delete(COLLECTION, id);

      // Update employee performance
      await this.updateEmployeeTaskCount(task.assignedTo);

      // Log audit
      await auditService.log({
        action: 'TASK_DELETED',
        performedBy: deletedBy,
        targetResource: 'tasks',
        targetId: id,
        details: { title: task.title }
      });

      return { message: 'Task deleted successfully' };
    } catch (error) {
      throw error;
    }
  }

  // Explainable Task Delay Risk Evaluation (multi-factor heuristic)
  evaluateTaskDelayRisk(task, referenceDate = new Date()) {
    if (task.status === 'completed' || task.status === 'cancelled') {
      return {
        delayRisk: 'none',
        shouldAlert: false,
        score: 0,
        factors: ['Task is already closed']
      };
    }

    const deadline = new Date(task.deadline);
    const daysUntilDeadline = Number.isNaN(deadline.getTime())
      ? 999
      : (deadline - referenceDate) / (1000 * 60 * 60 * 24);
    const progress = Number(task.progress || 0);
    const estimatedHours = Number(task.estimatedHours || 0);
    const remainingWorkRatio = Math.max(0, 1 - Math.min(progress, 100) / 100);
    const factors = [];
    let score = 0;

    if (daysUntilDeadline < 0 || task.status === 'overdue') {
      const overdueDays = daysUntilDeadline < 0 ? Math.max(1, Math.ceil(Math.abs(daysUntilDeadline))) : 1;
      score += 75;
      factors.push(`Overdue by ${overdueDays} day(s)`);
    } else if (daysUntilDeadline <= 1) {
      score += 55;
      factors.push('Due within 24 hours');
    } else if (daysUntilDeadline <= 2 && task.status === 'pending') {
      score += 50;
      factors.push('Still pending within 48 hours of deadline');
    } else if (daysUntilDeadline <= 3) {
      score += 32;
      factors.push(`Due in ${Math.ceil(daysUntilDeadline)} day(s)`);
    } else if (daysUntilDeadline <= 5 && task.status === 'pending') {
      score += 22;
      factors.push('Not yet started with <= 5 days remaining');
    }

    if (task.priority === 'critical') {
      score += 22;
      factors.push('Critical priority impact');
    } else if (task.priority === 'high') {
      score += 15;
      factors.push('High priority impact');
    } else if (task.priority === 'medium') {
      score += 6;
    }

    if (task.status === 'pending' && progress === 0 && daysUntilDeadline <= 5) {
      score += 10;
      factors.push('0% progress logged');
    } else if (task.status === 'in-progress' && progress < 40 && daysUntilDeadline <= 2) {
      score += 15;
      factors.push(`Only ${progress}% progress with tight deadline`);
    }

    if (estimatedHours > 0 && daysUntilDeadline > 0) {
      const remainingHours = estimatedHours * remainingWorkRatio;
      const availableWorkHours = Math.max(1, daysUntilDeadline * 6);
      if (remainingHours > availableWorkHours) {
        score += 15;
        factors.push(`~${Math.round(remainingHours)}h remaining vs ~${Math.round(availableWorkHours)}h capacity window`);
      }
    }

    if (Array.isArray(task.dependencies) && task.dependencies.length > 0) {
      score += 8;
      factors.push(`${task.dependencies.length} task dependency link(s)`);
    }

    let delayRisk = 'none';
    if (daysUntilDeadline < 0 || task.status === 'overdue' || score >= 75) {
      delayRisk = 'critical';
    } else if (score >= 48 || task.status === 'blocked') {
      delayRisk = 'high';
    } else if (score >= 22) {
      delayRisk = 'medium';
    }

    const shouldAlert = delayRisk === 'critical' || delayRisk === 'high';
    if (factors.length === 0) {
      factors.push('Schedule and progress are within healthy thresholds');
    }

    return {
      delayRisk,
      shouldAlert,
      score: Math.min(100, score),
      daysUntilDeadline: Number(daysUntilDeadline.toFixed(1)),
      factors
    };
  }

  // AI Logic: Task Delay Prediction
  async analyzeTaskDelayRisk(taskId) {
    try {
      const task = await this.getTaskById(taskId);
      
      if (task.status === 'completed' || task.status === 'cancelled') {
        if (task.delayRisk !== 'none') {
          return await dbService.update(COLLECTION, taskId, { delayRisk: 'none' });
        }
        return task;
      }

      const evaluation = this.evaluateTaskDelayRisk(task);
      const { delayRisk, shouldAlert, factors } = evaluation;
      const deadline = new Date(task.deadline);

      // Update task with delay risk
      const updatedTask = await dbService.update(COLLECTION, taskId, { delayRisk });

      // Create alert if high/critical risk and no identical active alert exists
      if (shouldAlert) {
        const existingAlerts = await alertService.getActiveAlerts();
        const duplicateAlert = existingAlerts.find(
          (a) => a.type === 'TASK_DELAY_RISK' && a.metadata?.taskId === task.id
        );

        if (!duplicateAlert) {
          const employee = await employeeService.getEmployeeByUserId(task.assignedTo);

          await alertService.createAlert({
            type: 'TASK_DELAY_RISK',
            severity: delayRisk === 'critical' ? 'high' : 'medium',
            title: `Task Delay Risk: ${task.title}`,
            message: `Task "${task.title}" is at ${delayRisk} risk of delay (Deadline: ${deadline.toLocaleDateString()}). Factors: ${factors.slice(0, 2).join('; ')}.`,
            userId: task.assignedTo,
            metadata: {
              taskId: task.id,
              taskTitle: task.title,
              deadline: task.deadline,
              status: task.status,
              delayRisk,
              factors,
              assignedTo: employee?.name || 'Assignee'
            }
          });
        }
      }

      return updatedTask;
    } catch (error) {
      console.error('Error analyzing task delay:', error);
    }
  }

  // AI Logic: Workload Balance Detection
  async checkWorkloadBalance(employeeId) {
    try {
      const allEmployeeTasks = await this.getAllTasks({ assignedTo: employeeId });
      const activeTasks = allEmployeeTasks.filter(
        (t) => t.status !== 'completed' && t.status !== 'cancelled'
      );
      const pendingCount = activeTasks.filter((t) => t.status === 'pending').length;
      const inProgressCount = activeTasks.filter((t) => t.status === 'in-progress').length;

      const totalActiveTasks = activeTasks.length;
      const OVERLOAD_THRESHOLD = 8;

      if (totalActiveTasks >= OVERLOAD_THRESHOLD) {
        const existingAlerts = await alertService.getActiveAlerts();
        const duplicateAlert = existingAlerts.find(
          (a) => a.type === 'WORKLOAD_OVERLOAD' && String(a.userId) === String(employeeId)
        );

        if (!duplicateAlert) {
          const employee = await employeeService.getEmployeeByUserId(employeeId);

          await alertService.createAlert({
            type: 'WORKLOAD_OVERLOAD',
            severity: 'high',
            title: `Workload Overload: ${employee?.name || 'Team Member'}`,
            message: `${employee?.name || 'Employee'} has ${totalActiveTasks} active tasks (${pendingCount} pending, ${inProgressCount} in progress) — potential overload.`,
            userId: employeeId,
            metadata: {
              totalTasks: totalActiveTasks,
              pendingTasks: pendingCount,
              inProgressTasks: inProgressCount,
              employeeName: employee?.name || 'Unknown'
            }
          });
        }
      }
    } catch (error) {
      console.error('Error checking workload balance:', error);
    }
  }

  // Update employee performance metrics
  async updateEmployeeTaskCount(employeeId) {
    try {
      const completedTasks = await this.getAllTasks({ 
        assignedTo: employeeId,
        status: 'completed'
      });

      const pendingTasks = await this.getAllTasks({ 
        assignedTo: employeeId,
        status: 'pending'
      });

      const overdueTasks = await this.getOverdueTasks(employeeId);

      const employee = await employeeService.getEmployeeByUserId(employeeId);
      
      if (employee) {
        await employeeService.updatePerformance(employee.id, {
          completedTasks: completedTasks.length,
          pendingTasks: pendingTasks.length,
          overdueTasks: overdueTasks.length
        });
      }
    } catch (error) {
      console.error('Error updating employee task count:', error);
    }
  }

  async getOverdueTasks(employeeId) {
    try {
      const tasks = await this.getAllTasks({ assignedTo: employeeId });
      const now = new Date();

      return tasks.filter(task => {
        const deadline = new Date(task.deadline);
        return deadline < now && task.status !== 'completed' && task.status !== 'cancelled';
      });
    } catch (error) {
      return [];
    }
  }

  computeStatsFromTasks(tasks = []) {
    return {
      total: tasks.length,
      byStatus: {
        pending: tasks.filter(t => t.status === 'pending').length,
        inProgress: tasks.filter(t => t.status === 'in-progress').length,
        inReview: tasks.filter(t => t.status === 'in-review').length,
        blocked: tasks.filter(t => t.status === 'blocked').length,
        overdue: tasks.filter(t => t.status === 'overdue').length,
        completed: tasks.filter(t => t.status === 'completed').length,
        cancelled: tasks.filter(t => t.status === 'cancelled').length
      },
      byPriority: {
        critical: tasks.filter(t => t.priority === 'critical').length,
        high: tasks.filter(t => t.priority === 'high').length,
        medium: tasks.filter(t => t.priority === 'medium').length,
        low: tasks.filter(t => t.priority === 'low').length
      },
      delayRisk: {
        critical: tasks.filter(t => t.delayRisk === 'critical').length,
        high: tasks.filter(t => t.delayRisk === 'high').length,
        medium: tasks.filter(t => t.delayRisk === 'medium').length,
        none: tasks.filter(t => t.delayRisk === 'none').length
      }
    };
  }

  async getTaskStats(filters = {}) {
    try {
      const tasks = await this.getAllTasks(filters);
      return this.computeStatsFromTasks(tasks);
    } catch (error) {
      throw error;
    }
  }

  // Run AI analysis on all active tasks
  async runAIAnalysis() {
    try {
      const allTasks = await dbService.findAll(COLLECTION);
      const activeTasks = allTasks.filter(
        (task) => task.status !== 'completed' && task.status !== 'cancelled'
      );
      const riskCounts = { critical: 0, high: 0, medium: 0, none: 0 };

      for (const task of activeTasks) {
        const updated = await this.analyzeTaskDelayRisk(task.id);
        const risk = updated?.delayRisk || 'none';
        riskCounts[risk] = (riskCounts[risk] || 0) + 1;
      }

      return {
        message: 'AI analysis completed',
        tasksAnalyzed: activeTasks.length,
        totalTasks: allTasks.length,
        riskBreakdown: riskCounts
      };
    } catch (error) {
      throw error;
    }
  }
}

module.exports = new TaskService();
