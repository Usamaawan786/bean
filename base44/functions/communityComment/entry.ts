import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';
import { publicComment, displayNameFor, rateLimit } from '../../shared/communityView.ts';

// Comment writes for the community feed. Runs server-side so comment counts and
// notifications keep working now that raw Comment records are not publicly readable.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const action = body.action || 'add';
    const svc = base44.asServiceRole.entities;
    const isAdmin = user.role === 'admin';

    if (action === 'add') {
      const postId = body.postId;
      const content = String(body.content || '').trim();
      if (!postId) return Response.json({ error: 'postId is required' }, { status: 400 });
      if (!content) return Response.json({ error: 'Comment cannot be empty' }, { status: 400 });
      if (content.length > 2000) return Response.json({ error: 'Comment is too long' }, { status: 400 });

      const post = await svc.CommunityPost.get(postId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (!post) return Response.json({ error: 'Post not found' }, { status: 404 });
      if (['hidden', 'removed'].includes(post.moderation_status)) {
        return Response.json({ error: 'Post is not open for comments' }, { status: 400 });
      }

      let parent = null;
      if (body.parentCommentId) {
        parent = await svc.Comment.get(body.parentCommentId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
        if (!parent || parent.post_id !== postId) parent = null;
      }

      const name = displayNameFor(user);
      const created = await svc.Comment.create({
        post_id: postId,
        author_user_id: user.id,
        author_email: user.email,
        author_name: name,
        author_profile_picture: user.profile_picture || null,
        content,
        likes_count: 0,
        liked_by: [],
        parent_comment_id: parent?.id || null,
        reply_to_author: parent?.author_name || null,
      });

      const total = await svc.Comment.count({ post_id: postId });
      await svc.CommunityPost.update(postId, { comments_count: total });

      const toEmail = parent?.author_email || post.author_email;
      if (toEmail && toEmail !== user.email) {
        base44.asServiceRole.functions
          .invoke('notifyCommunityActivity', {
            type: parent ? 'reply' : 'comment',
            toEmail,
            fromEmail: user.email,
            fromName: name,
            fromPicture: user.profile_picture || null,
            postId,
            message: parent ? `${name} replied to your comment 💬` : `${name} commented on your post ☕`,
          })
          .catch(() => {});
      }

      return Response.json({ comment: publicComment(created, user), comments_count: total });
    }

    if (action === 'like') {
      if (!body.commentId) return Response.json({ error: 'commentId is required' }, { status: 400 });
      const comment = await svc.Comment.get(body.commentId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (!comment) return Response.json({ error: 'Comment not found' }, { status: 404 });

      const likedBy = Array.isArray(comment.liked_by) ? comment.liked_by : [];
      const isLiked = likedBy.includes(user.email);
      const next = isLiked ? likedBy.filter((e) => e !== user.email) : [...likedBy, user.email];
      await svc.Comment.update(comment.id, { liked_by: next, likes_count: next.length });

      return Response.json({ liked: !isLiked, likes_count: next.length });
    }

    if (action === 'delete') {
      if (!body.commentId) return Response.json({ error: 'commentId is required' }, { status: 400 });
      const comment = await svc.Comment.get(body.commentId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (!comment) return Response.json({ error: 'Comment not found' }, { status: 404 });
      if (!isAdmin && comment.author_email !== user.email) {
        return Response.json({ error: 'You can only delete your own comments' }, { status: 403 });
      }

      await svc.Comment.deleteMany({ parent_comment_id: comment.id });
      await svc.Comment.delete(comment.id);

      const total = await svc.Comment.count({ post_id: comment.post_id });
      await svc.CommunityPost.update(comment.post_id, { comments_count: total });

      return Response.json({ success: true, comments_count: total });
    }

    // Mention notifications: the page sends member ids, the server resolves the
    // address and sends the notification, so no email ever reaches the browser.
    if (action === 'notifyMentions') {
      const postId = body.postId || null;
      const ids = Array.isArray(body.userIds) ? body.userIds.slice(0, 10) : [];
      if (!ids.length) return Response.json({ success: true });

      const fromName = displayNameFor(user);
      await Promise.allSettled(
        ids.filter((id) => id && id !== user.id).map(async (id) => {
          const rows = await svc.User.filter({ id }, '-created_date', 1, 0);
          const target = rows?.[0] || null;
          if (!target?.email || target.email === user.email) return;
          await base44.asServiceRole.functions.invoke('notifyCommunityActivity', {
            type: 'mention',
            toEmail: target.email,
            fromEmail: user.email,
            fromUserId: user.id,
            fromName,
            fromPicture: user.profile_picture || null,
            postId,
            message: `${fromName} mentioned you in a post ☕`,
          });
        })
      );

      return Response.json({ success: true });
    }

    if (action === 'deleteThread') {
      if (!body.postId) return Response.json({ error: 'postId is required' }, { status: 400 });
      const post = await svc.CommunityPost.get(body.postId).catch((e) => (e.status === 404 ? null : Promise.reject(e)));
      if (!post) return Response.json({ error: 'Post not found' }, { status: 404 });
      if (!isAdmin && post.created_by_id !== user.id) {
        return Response.json({ error: 'You can only delete your own posts' }, { status: 403 });
      }

      await svc.Comment.deleteMany({ post_id: post.id });
      await svc.CommunityPost.delete(post.id);

      return Response.json({ success: true });
    }

    return Response.json({ error: 'Unknown action' }, { status: 400 });
  } catch (error) {
    const limited = rateLimit(error);
    if (limited) return limited;
    return Response.json({ error: error.message }, { status: 500 });
  }
}