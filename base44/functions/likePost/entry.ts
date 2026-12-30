import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';
import { rateLimit } from '../../shared/communityView.ts';

export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const { postId } = await req.json().catch(() => ({}));
    if (!postId) return Response.json({ error: 'postId required' }, { status: 400 });

    const posts = await base44.asServiceRole.entities.CommunityPost.filter({ id: postId });
    const post = posts[0];
    if (!post) return Response.json({ error: 'Post not found' }, { status: 404 });

    const likedBy = Array.isArray(post.liked_by) ? post.liked_by : [];
    const isLiked = likedBy.includes(user.email);
    const newLikedBy = isLiked ? likedBy.filter((e) => e !== user.email) : [...likedBy, user.email];

    await base44.asServiceRole.entities.CommunityPost.update(postId, {
      liked_by: newLikedBy,
      likes_count: newLikedBy.length,
    });

    // Notify the author here (server-side) so the client never needs their email.
    if (!isLiked && post.author_email && post.author_email !== user.email) {
      const fromName = user.display_name || user.full_name || 'A member';
      base44.asServiceRole.functions
        .invoke('notifyCommunityActivity', {
          type: 'like',
          toEmail: post.author_email,
          fromEmail: user.email,
          fromName,
          fromPicture: user.profile_picture || null,
          postId,
          postLikesCount: newLikedBy.length,
        })
        .catch(() => {});
    }

    return Response.json({ liked: !isLiked, likes_count: newLikedBy.length });
  } catch (error) {
    const limited = rateLimit(error);
    if (limited) return limited;
    return Response.json({ error: error.message }, { status: 500 });
  }
}