const dbService = require('../utils/dbService');
const auditService = require('./auditService');
const alertService = require('./alertService');

const COLLECTION = 'interviews';

class InterviewService {
  async createInterview(interviewData, createdBy) {
    try {
      const interview = {
        candidateName: interviewData.candidateName,
        candidateEmail: interviewData.candidateEmail,
        position: interviewData.position,
        department: interviewData.department,
        date: interviewData.date,
        time: interviewData.time,
        interviewers: interviewData.interviewers || [],
        interviewType: interviewData.interviewType || 'technical',
        status: 'scheduled',
        resumeLink: interviewData.resumeLink || null,
        notes: interviewData.notes || '',
        feedback: [],
        aiScore: 0,
        decision: null
      };

      const createdInterview = await dbService.create(COLLECTION, interview);

      // Calculate AI score based on keywords
      const score = await this.calculateCandidateScore(createdInterview);
      await dbService.update(COLLECTION, createdInterview.id, { aiScore: score });

      // Log audit
      await auditService.log({
        action: 'INTERVIEW_CREATED',
        performedBy: createdBy,
        targetResource: 'interviews',
        targetId: createdInterview.id,
        details: { candidateName: interview.candidateName, position: interview.position }
      });

      return { ...createdInterview, aiScore: score };
    } catch (error) {
      throw error;
    }
  }

  // Explainable Candidate Scoring Breakdown (multi-factor heuristic)
  evaluateCandidateScore(interview) {
    let score = 50; // Base baseline
    const factors = [{ label: 'Baseline candidate profile', impact: 50 }];

    const positionKeywords = [
      { key: 'senior', points: 15, label: 'Seniority alignment ("senior")' },
      { key: 'lead', points: 12, label: 'Leadership scope ("lead")' },
      { key: 'architect', points: 12, label: 'Architecture scope ("architect")' },
      { key: 'manager', points: 10, label: 'Management track ("manager")' },
      { key: 'engineer', points: 8, label: 'Core engineering role' },
      { key: 'developer', points: 8, label: 'Core development role' },
      { key: 'specialist', points: 7, label: 'Domain specialist role' },
      { key: 'analyst', points: 7, label: 'Analytical role alignment' }
    ];

    const position = String(interview.position || '').toLowerCase();
    for (const item of positionKeywords) {
      if (position.includes(item.key)) {
        score += item.points;
        factors.push({ label: item.label, impact: item.points });
      }
    }

    if (interview.resumeLink) {
      score += 5;
      factors.push({ label: 'Resume link provided for review', impact: 5 });
    }

    if (Array.isArray(interview.interviewers) && interview.interviewers.length > 0) {
      score += 4;
      factors.push({ label: `${interview.interviewers.length} interviewer(s) assigned`, impact: 4 });
    }

    const feedbackList = Array.isArray(interview.feedback) ? interview.feedback : [];
    if (feedbackList.length > 0) {
      const ratings = feedbackList
        .map((f) => Number(f.rating))
        .filter((r) => !Number.isNaN(r) && r > 0);
      if (ratings.length > 0) {
        const avgRating = ratings.reduce((sum, r) => sum + r, 0) / ratings.length;
        const feedbackDelta = Math.round((avgRating - 3) * 8);
        score += feedbackDelta;
        factors.push({
          label: `Interviewer feedback average (${avgRating.toFixed(1)}/5 across ${ratings.length} review(s))`,
          impact: feedbackDelta
        });
      }
      const hireRecs = feedbackList.filter((f) =>
        String(f.recommendation || '').toLowerCase().includes('hire')
      ).length;
      if (hireRecs > 0) {
        score += Math.min(10, hireRecs * 5);
        factors.push({ label: `${hireRecs} positive hire recommendation(s)`, impact: Math.min(10, hireRecs * 5) });
      }
    } else {
      factors.push({ label: 'Awaiting interviewer feedback (preliminary score)', impact: 0 });
    }

    const finalScore = Math.max(0, Math.min(100, Math.round(score)));
    return {
      score: finalScore,
      confidence: feedbackList.length > 0 ? 'high' : 'preliminary',
      factors
    };
  }

  // AI Logic: Candidate Ranking
  async calculateCandidateScore(interview) {
    try {
      return this.evaluateCandidateScore(interview).score;
    } catch (error) {
      return 50;
    }
  }

  async getAllInterviews(filters = {}) {
    try {
      let interviews = await dbService.findAll(COLLECTION);

      if (filters.status) {
        interviews = interviews.filter(i => i.status === filters.status);
      }

      if (filters.position) {
        interviews = interviews.filter(i => 
          i.position.toLowerCase().includes(filters.position.toLowerCase())
        );
      }

      if (filters.department) {
        interviews = interviews.filter(i => i.department === filters.department);
      }

      // Sort by date
      interviews.sort((a, b) => new Date(a.date) - new Date(b.date));

      return interviews;
    } catch (error) {
      throw error;
    }
  }

  async getInterviewById(id) {
    try {
      const interview = await dbService.findById(COLLECTION, id);

      if (!interview) {
        const error = new Error('Interview not found');
        error.statusCode = 404;
        throw error;
      }

      return interview;
    } catch (error) {
      throw error;
    }
  }

  async updateInterview(id, updates, updatedBy) {
    try {
      await this.getInterviewById(id);

      const updatedInterview = await dbService.update(COLLECTION, id, updates);

      // Log audit
      await auditService.log({
        action: 'INTERVIEW_UPDATED',
        performedBy: updatedBy,
        targetResource: 'interviews',
        targetId: id,
        details: { updates }
      });

      return updatedInterview;
    } catch (error) {
      throw error;
    }
  }

  async addFeedback(interviewId, feedback, reviewerId) {
    try {
      const interview = await this.getInterviewById(interviewId);

      const feedbackEntry = {
        reviewerId,
        rating: feedback.rating,
        comments: feedback.comments,
        recommendation: feedback.recommendation,
        timestamp: new Date().toISOString()
      };

      const updatedFeedback = [...(interview.feedback || []), feedbackEntry];
      const nextScore = await this.calculateCandidateScore({
        ...interview,
        feedback: updatedFeedback
      });

      const updatedInterview = await dbService.update(COLLECTION, interviewId, {
        feedback: updatedFeedback,
        aiScore: nextScore
      });

      return updatedInterview;
    } catch (error) {
      throw error;
    }
  }

  async getRankedCandidates() {
    try {
      const interviews = await dbService.findAll(COLLECTION);
      
      // Sort by AI score descending
      const ranked = interviews
        .filter(i => i.status !== 'rejected')
        .sort((a, b) => b.aiScore - a.aiScore);

      return ranked;
    } catch (error) {
      throw error;
    }
  }

  async deleteInterview(id, deletedBy) {
    try {
      const interview = await this.getInterviewById(id);

      await dbService.delete(COLLECTION, id);

      // Log audit
      await auditService.log({
        action: 'INTERVIEW_DELETED',
        performedBy: deletedBy,
        targetResource: 'interviews',
        targetId: id,
        details: { candidateName: interview.candidateName }
      });

      return { message: 'Interview deleted successfully' };
    } catch (error) {
      throw error;
    }
  }
}

module.exports = new InterviewService();
