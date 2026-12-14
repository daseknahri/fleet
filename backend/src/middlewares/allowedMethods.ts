import { NextFunction, Request, Response } from 'express'

/**
 * Allowed methods.
 *
 * @type {string[]}
 */
// R18 — HEAD is a safe read (Express serves it from GET handlers);
// TRACE stays blocked.
const ALLOWED_METHODS = ['OPTIONS', 'GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']

/**
 * Allowed methods middleware.
 * Do not allow TRACE method to prevent XST attacks.
 *
 * @export
 * @param {Request} req
 * @param {Response} res
 * @param {NextFunction} next
 * @returns {*}
 */
export default (req: Request, res: Response, next: NextFunction) => {
    if (!ALLOWED_METHODS.includes(req.method)) {
        res
            .status(405)
            .send('Method Not Allowed')
        return
    }
    next()
}
