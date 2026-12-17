import { Router } from 'express';
import { asyncHandler } from '../middleware/async-handler';
import { requireAuth } from '../middleware/auth';
import { createCommunityPost, listCommunityPosts, readCommunityPhoto } from '../controllers/community.controller';

export const communityRouter = Router();

communityRouter.get('/feed', asyncHandler(listCommunityPosts));
communityRouter.get('/images/:photoKey', asyncHandler(readCommunityPhoto));
communityRouter.post('/posts', requireAuth, asyncHandler(createCommunityPost));
