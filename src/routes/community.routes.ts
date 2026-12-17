import { Router } from 'express';
import { asyncHandler } from '../middleware/async-handler';
import { requireAuth } from '../middleware/auth';
import { createCommunityPost, listCommunityPosts } from '../controllers/community.controller';

export const communityRouter = Router();

communityRouter.get('/feed', asyncHandler(listCommunityPosts));
communityRouter.post('/posts', requireAuth, asyncHandler(createCommunityPost));
