import { createClientFromRequest } from 'npm:@base44/sdk@0.8.74';
import { rateLimit } from '../../shared/communityView.ts';

// Follow / unfollow by non-email user id. Lists are stored as user ids so a
// member's own record never carries another member's email address.
export default async function (req) {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth.me().catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body = await req.json().catch(() => ({}));
    const { targetUserId, targetEmail, action } = body;
    if (!action) return Response.json({ error: 'Missing action' }, { status: 400 });

    const svc = base44.asServiceRole.entities;
    // App users are only readable through the positional forms.
    const findUser = async (query) => {
      const rows = await svc.User.filter(query, '-created_date', 5, 0);
      return rows?.[0] || null;
    };

    let target = null;
    if (targetUserId) {
      target = await findUser({ id: targetUserId });
    } else if (targetEmail) {
      target = await findUser({ email: String(targetEmail).trim().toLowerCase() });
    }
    if (!target) return Response.json({ error: 'Member not found' }, { status: 404 });
    if (target.id === user.id) return Response.json({ error: 'Cannot follow yourself' }, { status: 400 });

    const currentFollowing = Array.isArray(user.following) ? user.following : [];
    const targetFollowers = Array.isArray(target.followers) ? target.followers : [];
    const alreadyFollowing =
      currentFollowing.includes(target.id) || currentFollowing.includes(target.email);

    if (action === 'follow') {
      if (!alreadyFollowing) {
        await base44.auth.updateMe({
          following: [...currentFollowing.filter((e) => e !== target.email && e !== target.id), target.id],
        });
        if (!targetFollowers.includes(user.id)) {
          await svc.User.update(target.id, { followers: [...targetFollowers.filter((e) => e !== user.email), user.id] });
        }
        base44.asServiceRole.functions
          .invoke('notifyCommunityActivity', {
            type: 'follow',
            toEmail: target.email,
            fromEmail: user.email,
            fromUserId: user.id,
            fromName: user.display_name || user.full_name || 'A member',
            fromPicture: user.profile_picture || null,
          })
          .catch(() => {});
      }
      return Response.json({ success: true, action: alreadyFollowing ? 'already_following' : 'followed', following: true });
    }

    if (action === 'unfollow') {
      await base44.auth.updateMe({
        following: currentFollowing.filter((e) => e !== target.email && e !== target.id),
      });
      await svc.User.update(target.id, {
        followers: targetFollowers.filter((e) => e !== user.email && e !== user.id),
      });
      return Response.json({ success: true, action: 'unfollowed', following: false });
    }

    return Response.json({ error: 'Invalid action' }, { status: 400 });
  } catch (error) {
    const limited = rateLimit(error);
    if (limited) return limited;
    return Response.json({ error: error.message }, { status: 500 });
  }
}